import 'dotenv/config';
import bcrypt from 'bcryptjs';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import jwt from 'jsonwebtoken';
import multer from 'multer';
import Stripe from 'stripe';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, expirePaymentHolds } from './db.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const uploadDirectory = resolve(here, 'uploads');
mkdirSync(uploadDirectory, { recursive: true });

const app = express();
const port = Number(process.env.PORT ?? 3001);
const jwtSecret = process.env.JWT_SECRET ?? 'dev-only-change-this-secret';
const publicBaseUrl = process.env.PUBLIC_BASE_URL ?? 'http://localhost:4201';
const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;

if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET must be configured in production.');
}

app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(cors({ origin: process.env.CLIENT_ORIGIN ?? 'http://localhost:4201' }));
app.use('/uploads', express.static(uploadDirectory));

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const fail = (status, message) => {
  throw new HttpError(status, message);
};

const isText = value => typeof value === 'string' && value.trim().length > 0;
const parsePositiveId = value => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
};

function requireFields(body, fields) {
  for (const field of fields) {
    if (!isText(body[field])) fail(400, `A(z) ${field} mező kitöltése kötelező.`);
  }
}

function authenticate(roles = []) {
  return (req, _res, next) => {
    const header = req.get('authorization');
    const token = header?.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) return next(new HttpError(401, 'Jelentkezz be a folytatáshoz.'));
    try {
      const signedInUser = jwt.verify(token, jwtSecret);
      const user = db.prepare('SELECT id, name, role, active FROM users WHERE id = ?')
        .get(parsePositiveId(signedInUser.sub));
      if (!user || !user.active) return next(new HttpError(401, 'A felhasználói fiók nem aktív.'));
      req.user = { ...signedInUser, name: user.name, role: user.role };
      if (roles.length && !roles.includes(user.role)) {
        return next(new HttpError(403, 'Ehhez a művelethez nincs jogosultságod.'));
      }
      return next();
    } catch (error) {
      if (error instanceof jwt.JsonWebTokenError || error instanceof jwt.TokenExpiredError) {
        return next(new HttpError(401, 'A munkamenet lejárt, jelentkezz be újra.'));
      }
      return next(error);
    }
  };
}

const adminOnly = authenticate(['admin']);
const staffOnly = authenticate(['admin', 'cashier']);

function getShow(showId) {
  expirePaymentHolds();
  return db.prepare(`
    SELECT s.id, s.starts_at AS startsAt, s.base_price AS basePrice,
      f.id AS filmId, f.title, f.genre, f.duration_minutes AS durationMinutes,
      f.description, f.poster_url AS posterUrl,
      r.id AS roomId, r.name AS roomName,
      v.id AS venueId, v.name AS venueName, v.address AS venueAddress
    FROM shows s
    JOIN films f ON f.id = s.film_id
    JOIN rooms r ON r.id = s.room_id
    JOIN venues v ON v.id = r.venue_id
    WHERE s.id = ? AND s.active = 1
  `).get(showId);
}

function getSeatList(showId) {
  const show = getShow(showId);
  if (!show) return null;
  return db.prepare(`
    SELECT seat.id, seat.row_label AS row, seat.seat_number AS number, seat.sector,
      COALESCE(setting.price, sector_price.price, ?) AS price,
      setting.price AS customPrice,
      CASE
        WHEN setting.blocked = 1 THEN 'blocked'
        WHEN occupied.status = 'paid' THEN 'sold'
        WHEN occupied.status IN ('reserved', 'payment_pending') THEN 'reserved'
        ELSE 'free'
      END AS status
    FROM room_seats seat
    LEFT JOIN show_seat_settings setting ON setting.show_id = ? AND setting.seat_id = seat.id
    LEFT JOIN show_sector_prices sector_price ON sector_price.show_id = ? AND sector_price.sector = seat.sector
    LEFT JOIN (
      SELECT rs.seat_id, r.status
      FROM reservation_seats rs
      JOIN reservations r ON r.id = rs.reservation_id
      WHERE r.show_id = ? AND r.status IN ('reserved', 'payment_pending', 'paid')
    ) occupied ON occupied.seat_id = seat.id
    WHERE seat.room_id = ?
    ORDER BY seat.row_label, seat.seat_number
  `).all(show.basePrice, showId, showId, showId, show.roomId);
}

function getReservation(reservationId) {
  const reservation = db.prepare(`
    SELECT reservation.id, reservation.code, reservation.guest_name AS guestName,
      reservation.guest_email AS guestEmail, reservation.status, reservation.channel,
      reservation.created_at AS createdAt, reservation.hold_expires_at AS holdExpiresAt,
      show.id AS showId, show.starts_at AS startsAt, film.title AS filmTitle,
      room.name AS roomName, venue.name AS venueName
    FROM reservations reservation
    JOIN shows show ON show.id = reservation.show_id
    JOIN films film ON film.id = show.film_id
    JOIN rooms room ON room.id = show.room_id
    JOIN venues venue ON venue.id = room.venue_id
    WHERE reservation.id = ?
  `).get(reservationId);
  if (!reservation) return null;
  reservation.seats = db.prepare(`
    SELECT seat.id, seat.row_label AS row, seat.seat_number AS number, seat.sector,
      reserved.price, ticket.ticket_code AS ticketCode
    FROM reservation_seats reserved
    JOIN room_seats seat ON seat.id = reserved.seat_id
    LEFT JOIN tickets ticket ON ticket.reservation_id = reserved.reservation_id
      AND ticket.seat_id = reserved.seat_id
    WHERE reserved.reservation_id = ?
    ORDER BY seat.row_label, seat.seat_number
  `).all(reservationId);
  reservation.total = reservation.seats.reduce((total, seat) => total + seat.price, 0);
  return reservation;
}

function setReservationPaid(reservationId, expectedSessionId = null) {
  const markPaid = db.transaction(() => {
    const reservation = db.prepare('SELECT * FROM reservations WHERE id = ?').get(reservationId);
    if (!reservation) fail(404, 'A foglalás nem található.');
    if (reservation.status === 'paid') return;
    if (reservation.status !== 'payment_pending') fail(409, 'A foglalás már nem vár fizetésre.');
    if (expectedSessionId && reservation.stripe_session_id !== expectedSessionId) {
      fail(403, 'A fizetési munkamenet nem ehhez a foglaláshoz tartozik.');
    }
    if (reservation.hold_expires_at <= new Date().toISOString()) {
      db.prepare("UPDATE reservations SET status = 'expired' WHERE id = ?").run(reservationId);
      fail(409, 'A helyfoglalás lejárt. Válassz újra szabad helyeket.');
    }
    db.prepare("UPDATE reservations SET status = 'paid' WHERE id = ?").run(reservationId);
    const seats = db.prepare('SELECT seat_id, price FROM reservation_seats WHERE reservation_id = ?').all(reservationId);
    const addTicket = db.prepare(
      'INSERT OR IGNORE INTO tickets (id, reservation_id, seat_id, ticket_code, price, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    for (const seat of seats) {
      addTicket.run(randomUUID(), reservationId, seat.seat_id, `VG-${randomBytes(6).toString('hex').toUpperCase()}`, seat.price, new Date().toISOString());
    }
  });
  markPaid.immediate();
}

function createOrder({ showId, seatIds, guestName, guestEmail, mode, channel }) {
  expirePaymentHolds();
  if (!Array.isArray(seatIds) || seatIds.length === 0 || seatIds.length > 10) {
    fail(400, 'Válassz 1–10 ülőhelyet.');
  }
  if (new Set(seatIds).size !== seatIds.length || seatIds.some(id => typeof id !== 'string')) {
    fail(400, 'Az ülőhelyek listája érvénytelen.');
  }
  if (!['reserve', 'sell', 'pay'].includes(mode)) fail(400, 'Érvénytelen foglalási művelet.');
  requireFields({ guestName, guestEmail }, ['guestName', 'guestEmail']);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmail)) fail(400, 'Adj meg érvényes e-mail-címet.');
  const show = getShow(showId);
  if (!show || new Date(show.startsAt) <= new Date()) fail(404, 'Az előadás nem található vagy már elkezdődött.');

  const create = db.transaction(() => {
    const seats = db.prepare(`
      SELECT seat.id, COALESCE(setting.price, sector_price.price, ?) AS price, setting.blocked
      FROM room_seats seat
      LEFT JOIN show_seat_settings setting ON setting.show_id = ? AND setting.seat_id = seat.id
      LEFT JOIN show_sector_prices sector_price ON sector_price.show_id = ? AND sector_price.sector = seat.sector
      WHERE seat.room_id = ? AND seat.id IN (${seatIds.map(() => '?').join(',')})
    `).all(show.basePrice, showId, showId, show.roomId, ...seatIds);
    if (seats.length !== seatIds.length) fail(400, 'Egy vagy több választott szék nem ehhez a teremhez tartozik.');
    if (seats.some(seat => seat.blocked)) fail(409, 'A kiválasztott székek között letiltott hely is van.');
    const busy = db.prepare(`
      SELECT rs.seat_id
      FROM reservation_seats rs
      JOIN reservations r ON r.id = rs.reservation_id
      WHERE r.show_id = ? AND r.status IN ('reserved', 'payment_pending', 'paid')
        AND rs.seat_id IN (${seatIds.map(() => '?').join(',')})
    `).all(showId, ...seatIds);
    if (busy.length) fail(409, 'Egy kiválasztott helyet időközben lefoglaltak. Frissítsd a térképet.');

    const reservationId = randomUUID();
    const now = new Date();
    const soldAtBoxOffice = mode === 'sell' && channel === 'box-office';
    const status = soldAtBoxOffice ? 'paid' : mode === 'pay' ? 'payment_pending' : 'reserved';
    const expiresAt = status === 'payment_pending' ? new Date(now.getTime() + 30 * 60 * 1000).toISOString() : null;
    db.prepare(`
      INSERT INTO reservations (id, code, show_id, guest_name, guest_email, status, channel, created_at, hold_expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(reservationId, `VG-${randomBytes(4).toString('hex').toUpperCase()}`, showId, guestName.trim(), guestEmail.trim().toLowerCase(), status, channel, now.toISOString(), expiresAt);
    const addSeat = db.prepare('INSERT INTO reservation_seats (reservation_id, seat_id, price) VALUES (?, ?, ?)');
    for (const seat of seats) addSeat.run(reservationId, seat.id, seat.price);
    if (soldAtBoxOffice) {
      const addTicket = db.prepare(
        'INSERT INTO tickets (id, reservation_id, seat_id, ticket_code, price, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      );
      for (const seat of seats) {
        addTicket.run(randomUUID(), reservationId, seat.id, `VG-${randomBytes(6).toString('hex').toUpperCase()}`, seat.price, now.toISOString());
      }
    }
    return { reservationId, seats };
  });

  return create.immediate();
}

function listReservations({ status, showId, venueId, from, to } = {}) {
  expirePaymentHolds();
  const clauses = [];
  const values = [];
  if (status) {
    clauses.push('reservation.status = ?');
    values.push(status);
  }
  if (showId && parsePositiveId(showId)) {
    clauses.push('show.id = ?');
    values.push(Number(showId));
  }
  if (venueId && parsePositiveId(venueId)) {
    clauses.push('venue.id = ?');
    values.push(Number(venueId));
  }
  if (from) {
    clauses.push('show.starts_at >= ?');
    values.push(from);
  }
  if (to) {
    clauses.push('show.starts_at <= ?');
    values.push(to);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db.prepare(`
    SELECT reservation.id, reservation.code, reservation.guest_name AS guestName,
      reservation.guest_email AS guestEmail, reservation.status, reservation.channel,
      reservation.created_at AS createdAt, show.id AS showId, show.starts_at AS startsAt,
      film.title AS filmTitle, room.name AS roomName, venue.id AS venueId, venue.name AS venueName,
      COALESCE(SUM(reserved.price), 0) AS total,
      GROUP_CONCAT(seat.row_label || seat.seat_number, ', ') AS seats
    FROM reservations reservation
    JOIN shows show ON show.id = reservation.show_id
    JOIN films film ON film.id = show.film_id
    JOIN rooms room ON room.id = show.room_id
    JOIN venues venue ON venue.id = room.venue_id
    LEFT JOIN reservation_seats reserved ON reserved.reservation_id = reservation.id
    LEFT JOIN room_seats seat ON seat.id = reserved.seat_id
    ${where}
    GROUP BY reservation.id
    ORDER BY reservation.created_at DESC
    LIMIT 200
  `).all(...values);
  return rows;
}

function listShows() {
  expirePaymentHolds();
  return db.prepare(`
    SELECT s.id, s.starts_at AS startsAt, s.base_price AS basePrice,
      f.id AS filmId, f.title, f.genre, f.duration_minutes AS durationMinutes,
      f.description, f.poster_url AS posterUrl,
      r.id AS roomId, r.name AS roomName,
      v.id AS venueId, v.name AS venueName, v.address AS venueAddress,
      (SELECT COUNT(*) FROM room_seats seat WHERE seat.room_id = r.id) AS seatCount
    FROM shows s
    JOIN films f ON f.id = s.film_id
    JOIN rooms r ON r.id = s.room_id
    JOIN venues v ON v.id = r.venue_id
    WHERE s.active = 1 AND s.starts_at >= ?
    ORDER BY s.starts_at
  `).all(new Date().toISOString());
}

app.post('/api/payments/webhook', express.raw({ type: 'application/json' }), (req, res, next) => {
  if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) return next(new HttpError(503, 'A fizetési webhook nincs beállítva.'));
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.get('stripe-signature'), process.env.STRIPE_WEBHOOK_SECRET);
  } catch {
    return next(new HttpError(400, 'Érvénytelen Stripe aláírás.'));
  }
  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    const reservationId = session.metadata?.reservationId;
    if (reservationId && session.payment_status === 'paid') {
      try {
        setReservationPaid(reservationId, session.id);
      } catch (error) {
        if (!(error instanceof HttpError && error.status === 409)) return next(error);
      }
    }
  }
  return res.json({ received: true });
});

app.use(express.json({ limit: '1mb' }));

app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));

app.get('/api/meta', (_req, res) => {
  const venues = db.prepare('SELECT id, name, address FROM venues ORDER BY name').all();
  const rooms = db.prepare(`
    SELECT room.id, room.venue_id AS venueId, room.name,
      COUNT(DISTINCT seat.row_label) AS rowCount,
      COALESCE(MAX(row_sizes.seat_count), 0) AS seatsPerRow
    FROM rooms room
    LEFT JOIN room_seats seat ON seat.room_id = room.id
    LEFT JOIN (
      SELECT room_id, row_label, COUNT(*) AS seat_count
      FROM room_seats
      GROUP BY room_id, row_label
    ) row_sizes ON row_sizes.room_id = room.id AND row_sizes.row_label = seat.row_label
    GROUP BY room.id
    ORDER BY room.venue_id, room.name
  `).all();
  const films = db.prepare(`
    SELECT id, title, genre, duration_minutes AS durationMinutes, description, poster_url AS posterUrl
    FROM films ORDER BY title
  `).all();
  res.json({ venues, rooms, films, paymentEnabled: Boolean(stripe) });
});

app.get('/api/shows', (_req, res) => res.json(listShows()));
app.get('/api/shows/:showId/seats', (req, res) => {
  const showId = parsePositiveId(req.params.showId);
  if (!showId) fail(400, 'Érvénytelen előadásazonosító.');
  const seats = getSeatList(showId);
  if (!seats) fail(404, 'Az előadás nem található.');
  res.json(seats);
});

app.post('/api/auth/login', async (req, res) => {
  requireFields(req.body, ['email', 'password']);
  const user = db.prepare('SELECT * FROM users WHERE lower(email) = lower(?)').get(req.body.email.trim());
  if (!user || !user.active || !(await bcrypt.compare(req.body.password, user.password_hash))) {
    fail(401, 'Hibás e-mail-cím vagy jelszó.');
  }
  const token = jwt.sign({ sub: String(user.id), role: user.role, name: user.name }, jwtSecret, { expiresIn: '8h' });
  res.json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role } });
});

app.get('/api/auth/me', staffOnly, (req, res) => {
  const user = db.prepare('SELECT id, name, email, role FROM users WHERE id = ? AND active = 1').get(Number(req.user.sub));
  if (!user) fail(401, 'A felhasználói fiók nem aktív.');
  res.json(user);
});

app.post('/api/public/orders', async (req, res) => {
  const { showId: rawShowId, seatIds, guestName, guestEmail, mode } = req.body;
  const showId = parsePositiveId(rawShowId);
  if (!showId) fail(400, 'Érvénytelen előadásazonosító.');
  if (!['reserve', 'pay'].includes(mode)) fail(400, 'Válassz foglalást vagy kártyás fizetést.');
  if (mode === 'pay' && !stripe) fail(503, 'A kártyás fizetés nincs beállítva. Kérd a pénztár segítségét.');
  const order = createOrder({ showId, seatIds, guestName, guestEmail, mode, channel: 'online' });
  if (mode === 'reserve') return res.status(201).json(getReservation(order.reservationId));

  try {
    const reservation = getReservation(order.reservationId);
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      currency: 'huf',
      customer_email: guestEmail.trim(),
      line_items: reservation.seats.map(seat => ({
        quantity: 1,
        price_data: {
          currency: 'huf',
          unit_amount: seat.price,
          product_data: {
            name: `${reservation.filmTitle} — ${seat.row}${seat.number}`,
            description: `${reservation.venueName}, ${reservation.roomName}`,
          },
        },
      })),
      metadata: { reservationId: reservation.id },
      success_url: `${publicBaseUrl}/?payment=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${publicBaseUrl}/?payment=cancelled&reservation_id=${encodeURIComponent(reservation.id)}`,
      expires_at: Math.floor(Date.now() / 1000) + 30 * 60,
    });
    db.prepare('UPDATE reservations SET stripe_session_id = ? WHERE id = ?').run(session.id, order.reservationId);
    return res.status(201).json({ reservationId: order.reservationId, checkoutUrl: session.url });
  } catch (error) {
    db.prepare("UPDATE reservations SET status = 'cancelled' WHERE id = ? AND status = 'payment_pending'").run(order.reservationId);
    throw error;
  }
});

app.post('/api/public/payments/confirm', async (req, res) => {
  if (!stripe) fail(503, 'A kártyás fizetés nincs beállítva.');
  requireFields(req.body, ['sessionId']);
  const session = await stripe.checkout.sessions.retrieve(req.body.sessionId);
  if (session.payment_status !== 'paid' || !session.metadata?.reservationId) {
    fail(409, 'A fizetés még nem érkezett meg.');
  }
  setReservationPaid(session.metadata.reservationId, session.id);
  res.json(getReservation(session.metadata.reservationId));
});

app.post('/api/public/payments/cancel', async (req, res) => {
  requireFields(req.body, ['reservationId']);
  const reservation = db.prepare('SELECT * FROM reservations WHERE id = ?').get(req.body.reservationId);
  if (!reservation) fail(404, 'A foglalás nem található.');
  if (reservation.status === 'payment_pending' && reservation.stripe_session_id && stripe) {
    const session = await stripe.checkout.sessions.retrieve(reservation.stripe_session_id);
    if (session.payment_status === 'paid') fail(409, 'A fizetés már megtörtént.');
  }
  db.prepare("UPDATE reservations SET status = 'cancelled' WHERE id = ? AND status = 'payment_pending'").run(reservation.id);
  res.json({ cancelled: true });
});

app.post('/api/cashier/orders', staffOnly, (req, res) => {
  const showId = parsePositiveId(req.body.showId);
  if (!showId) fail(400, 'Válassz előadást.');
  const { seatIds, guestName, guestEmail, mode } = req.body;
  if (!['reserve', 'sell'].includes(mode)) fail(400, 'Válassz foglalást vagy jegyeladást.');
  const order = createOrder({
    showId,
    seatIds,
    guestName,
    guestEmail,
    mode: mode === 'sell' ? 'sell' : 'reserve',
    channel: 'box-office',
  });
  res.status(201).json(getReservation(order.reservationId));
});

app.get('/api/cashier/reservations', staffOnly, (_req, res) => {
  res.json(listReservations({ status: 'reserved' }));
});

app.post('/api/cashier/reservations/:reservationId/sell', staffOnly, (req, res) => {
  const id = req.params.reservationId;
  const sell = db.transaction(() => {
    const reservation = db.prepare('SELECT * FROM reservations WHERE id = ?').get(id);
    if (!reservation) fail(404, 'A foglalás nem található.');
    if (reservation.status !== 'reserved') fail(409, 'Csak aktív, még ki nem fizetett foglaláshoz adható jegy.');
    db.prepare("UPDATE reservations SET status = 'paid', channel = 'box-office' WHERE id = ?").run(id);
    const seats = db.prepare('SELECT seat_id, price FROM reservation_seats WHERE reservation_id = ?').all(id);
    const addTicket = db.prepare(
      'INSERT INTO tickets (id, reservation_id, seat_id, ticket_code, price, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    for (const seat of seats) {
      addTicket.run(randomUUID(), id, seat.seat_id, `VG-${randomBytes(6).toString('hex').toUpperCase()}`, seat.price, new Date().toISOString());
    }
  });
  sell.immediate();
  res.json(getReservation(id));
});

app.get('/api/admin/overview', adminOnly, (_req, res) => {
  const reservations = listReservations({});
  const sales = reservations.filter(item => item.status === 'paid');
  const ticketsSold = db.prepare('SELECT COUNT(*) AS count FROM tickets').get().count;
  res.json({
    shows: listShows(),
    reservations: reservations.slice(0, 100),
    users: db.prepare('SELECT id, name, email, role, active FROM users ORDER BY name').all(),
    stats: {
      reservationCount: reservations.filter(item => ['reserved', 'payment_pending'].includes(item.status)).length,
      ticketsSold,
      revenue: sales.reduce((sum, item) => sum + item.total, 0),
    },
  });
});

app.get('/api/admin/reservations', adminOnly, (req, res) => res.json(listReservations(req.query)));
app.get('/api/admin/sales', adminOnly, (req, res) =>
  res.json(listReservations({ ...req.query, status: 'paid' })),
);

app.post('/api/admin/venues', adminOnly, (req, res) => {
  requireFields(req.body, ['name', 'address']);
  const result = db.prepare('INSERT INTO venues (name, address) VALUES (?, ?)')
    .run(req.body.name.trim(), req.body.address.trim());
  res.status(201).json({ id: Number(result.lastInsertRowid) });
});

app.patch('/api/admin/venues/:venueId', adminOnly, (req, res) => {
  const venueId = parsePositiveId(req.params.venueId);
  if (!venueId) fail(400, 'Érvénytelen helyszínazonosító.');
  requireFields(req.body, ['name', 'address']);
  const result = db.prepare('UPDATE venues SET name = ?, address = ? WHERE id = ?')
    .run(req.body.name.trim(), req.body.address.trim(), venueId);
  if (!result.changes) fail(404, 'A helyszín nem található.');
  res.json({ updated: true });
});

function validateRoomLayout({ name, rowCount, seatsPerRow, frontSector, rearSector }) {
  requireFields({ name, frontSector, rearSector }, ['name', 'frontSector', 'rearSector']);
  const rows = Number(rowCount);
  const seats = Number(seatsPerRow);
  if (!Number.isInteger(rows) || rows < 1 || rows > 26) fail(400, 'A sorok száma 1 és 26 közé essen.');
  if (!Number.isInteger(seats) || seats < 1 || seats > 30) fail(400, 'Soronkét 1 és 30 közötti széket állíthatsz be.');
  if (frontSector.trim().length > 40 || rearSector.trim().length > 40) {
    fail(400, 'A szektornevek legfeljebb 40 karakteresek lehetnek.');
  }
  return { rows, seats, frontSector: frontSector.trim(), rearSector: rearSector.trim() };
}

app.post('/api/admin/venues/:venueId/rooms', adminOnly, (req, res) => {
  const venueId = parsePositiveId(req.params.venueId);
  if (!venueId) fail(400, 'Érvénytelen helyszínazonosító.');
  if (!db.prepare('SELECT 1 FROM venues WHERE id = ?').get(venueId)) fail(404, 'A helyszín nem található.');
  const layout = validateRoomLayout(req.body);
  const create = db.transaction(() => {
    const result = db.prepare('INSERT INTO rooms (venue_id, name) VALUES (?, ?)')
      .run(venueId, req.body.name.trim());
    const roomId = Number(result.lastInsertRowid);
    const addSeat = db.prepare(`
      INSERT INTO room_seats (id, room_id, row_label, seat_number, sector)
      VALUES (?, ?, ?, ?, ?)
    `);
    const firstSector = Math.ceil(layout.rows / 2);
    for (let rowNumber = 1; rowNumber <= layout.rows; rowNumber += 1) {
      const row = String.fromCharCode(64 + rowNumber);
      const sector = rowNumber <= firstSector ? layout.frontSector : layout.rearSector;
      for (let seatNumber = 1; seatNumber <= layout.seats; seatNumber += 1) {
        addSeat.run(`${roomId}-${row}-${seatNumber}`, roomId, row, seatNumber, sector);
      }
    }
    return roomId;
  });
  res.status(201).json({ id: create.immediate() });
});

app.patch('/api/admin/rooms/:roomId', adminOnly, (req, res) => {
  const roomId = parsePositiveId(req.params.roomId);
  const venueId = parsePositiveId(req.body.venueId);
  if (!roomId || !venueId) fail(400, 'Érvénytelen terem- vagy helyszínazonosító.');
  const room = db.prepare('SELECT id FROM rooms WHERE id = ? AND venue_id = ?').get(roomId, venueId);
  if (!room) fail(404, 'A terem nem található ezen a helyszínen.');
  const layout = validateRoomLayout(req.body);
  const edit = db.transaction(() => {
    const hasBookings = db.prepare(`
      SELECT 1
      FROM shows show
      JOIN reservations reservation ON reservation.show_id = show.id
      WHERE show.room_id = ?
      LIMIT 1
    `).get(roomId);
    if (hasBookings) fail(409, 'A korábbi foglalásokat tartalmazó terem ülésrendje nem módosítható.');
    db.prepare('DELETE FROM show_seat_settings WHERE seat_id IN (SELECT id FROM room_seats WHERE room_id = ?)')
      .run(roomId);
    db.prepare('DELETE FROM room_seats WHERE room_id = ?').run(roomId);
    db.prepare('UPDATE rooms SET name = ? WHERE id = ?').run(req.body.name.trim(), roomId);
    const addSeat = db.prepare(`
      INSERT INTO room_seats (id, room_id, row_label, seat_number, sector)
      VALUES (?, ?, ?, ?, ?)
    `);
    const firstSector = Math.ceil(layout.rows / 2);
    for (let rowNumber = 1; rowNumber <= layout.rows; rowNumber += 1) {
      const row = String.fromCharCode(64 + rowNumber);
      const sector = rowNumber <= firstSector ? layout.frontSector : layout.rearSector;
      for (let seatNumber = 1; seatNumber <= layout.seats; seatNumber += 1) {
        addSeat.run(`${roomId}-${row}-${seatNumber}`, roomId, row, seatNumber, sector);
      }
    }
  });
  edit.immediate();
  res.json({ updated: true });
});

app.post('/api/admin/films', adminOnly, (req, res) => {
  const { title, genre, durationMinutes, description } = req.body;
  requireFields(req.body, ['title', 'genre', 'description']);
  const duration = Number(durationMinutes);
  if (!Number.isInteger(duration) || duration < 1 || duration > 600) fail(400, 'A játékidő érvénytelen.');
  const result = db.prepare(`
    INSERT INTO films (title, genre, duration_minutes, description, poster_url)
    VALUES (?, ?, ?, ?, '')
  `).run(title.trim(), genre.trim(), duration, description.trim());
  res.status(201).json({ id: Number(result.lastInsertRowid) });
});

app.put('/api/admin/films/:filmId', adminOnly, (req, res) => {
  const filmId = parsePositiveId(req.params.filmId);
  if (!filmId) fail(400, 'Érvénytelen filmazonosító.');
  requireFields(req.body, ['title', 'genre', 'description']);
  const duration = Number(req.body.durationMinutes);
  if (!Number.isInteger(duration) || duration < 1 || duration > 600) fail(400, 'A játékidő érvénytelen.');
  const result = db.prepare(`
    UPDATE films SET title = ?, genre = ?, duration_minutes = ?, description = ?
    WHERE id = ?
  `).run(req.body.title.trim(), req.body.genre.trim(), duration, req.body.description.trim(), filmId);
  if (!result.changes) fail(404, 'A film nem található.');
  res.json({ updated: true });
});

const posterUpload = multer({
  storage: multer.diskStorage({
    destination: uploadDirectory,
    filename: (_req, file, callback) => {
      const extension = file.mimetype === 'image/png' ? '.png' : file.mimetype === 'image/webp' ? '.webp' : '.jpg';
      callback(null, `${randomUUID()}${extension}`);
    },
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, callback) => {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      return callback(new HttpError(400, 'Csak JPG, PNG vagy WebP plakát tölthető fel.'));
    }
    return callback(null, true);
  },
});

app.post('/api/admin/films/:filmId/poster', adminOnly, posterUpload.single('poster'), (req, res) => {
  const filmId = parsePositiveId(req.params.filmId);
  if (!filmId) fail(400, 'Érvénytelen filmazonosító.');
  if (!req.file) fail(400, 'Válassz egy plakátképet.');
  const updated = db.prepare('UPDATE films SET poster_url = ? WHERE id = ?')
    .run(`/uploads/${req.file.filename}`, filmId);
  if (!updated.changes) fail(404, 'A film nem található.');
  res.json({ posterUrl: `/uploads/${req.file.filename}` });
});

app.post('/api/admin/shows', adminOnly, (req, res) => {
  const filmId = parsePositiveId(req.body.filmId);
  const roomId = parsePositiveId(req.body.roomId);
  const price = Number(req.body.basePrice);
  const startsAt = new Date(req.body.startsAt);
  if (!filmId || !roomId || Number.isNaN(startsAt.getTime())) fail(400, 'Az előadás adatai érvénytelenek.');
  if (!Number.isInteger(price) || price < 0) fail(400, 'Az alapár nem lehet negatív.');
  if (!db.prepare('SELECT 1 FROM films WHERE id = ?').get(filmId)) fail(404, 'A film nem található.');
  if (!db.prepare('SELECT 1 FROM rooms WHERE id = ?').get(roomId)) fail(404, 'A terem nem található.');
  if (startsAt <= new Date()) fail(400, 'Az előadás kezdése jövőbeli időpont legyen.');
  const result = db.prepare('INSERT INTO shows (film_id, room_id, starts_at, base_price) VALUES (?, ?, ?, ?)')
    .run(filmId, roomId, startsAt.toISOString(), price);
  res.status(201).json({ id: Number(result.lastInsertRowid) });
});

app.patch('/api/admin/shows/:showId', adminOnly, (req, res) => {
  const showId = parsePositiveId(req.params.showId);
  const price = Number(req.body.basePrice);
  const startsAt = new Date(req.body.startsAt);
  if (!showId || Number.isNaN(startsAt.getTime())) fail(400, 'Az előadás adatai érvénytelenek.');
  if (!Number.isInteger(price) || price < 0) fail(400, 'Az alapár nem lehet negatív.');
  if (startsAt <= new Date()) fail(400, 'Az előadás kezdése jövőbeli időpont legyen.');
  const result = db.prepare('UPDATE shows SET starts_at = ?, base_price = ? WHERE id = ? AND active = 1')
    .run(startsAt.toISOString(), price, showId);
  if (!result.changes) fail(404, 'Az aktív előadás nem található.');
  res.json({ updated: true });
});

app.post('/api/admin/shows/:showId/archive', adminOnly, (req, res) => {
  const showId = parsePositiveId(req.params.showId);
  if (!showId) fail(400, 'Érvénytelen előadásazonosító.');
  const hasBookings = db.prepare(`
    SELECT 1 FROM reservations
    WHERE show_id = ? AND status IN ('reserved', 'payment_pending', 'paid')
    LIMIT 1
  `).get(showId);
  if (hasBookings) fail(409, 'Foglalással vagy eladott jeggyel rendelkező előadás nem vehető le a műsorról.');
  const result = db.prepare('UPDATE shows SET active = 0 WHERE id = ? AND active = 1').run(showId);
  if (!result.changes) fail(404, 'Az aktív előadás nem található.');
  res.json({ archived: true });
});

app.put('/api/admin/shows/:showId/sectors/:sector/pricing', adminOnly, (req, res) => {
  const showId = parsePositiveId(req.params.showId);
  const price = req.body.price === null || req.body.price === '' ? null : Number(req.body.price);
  if (!showId) fail(400, 'Érvénytelen előadásazonosító.');
  if (price !== null && (!Number.isInteger(price) || price < 0)) fail(400, 'Az ár érvénytelen.');
  if (!getShow(showId)) fail(404, 'Az előadás nem található.');
  if (price === null) {
    db.prepare('DELETE FROM show_sector_prices WHERE show_id = ? AND sector = ?').run(showId, req.params.sector);
  } else {
    db.prepare(`
      INSERT INTO show_sector_prices (show_id, sector, price) VALUES (?, ?, ?)
      ON CONFLICT(show_id, sector) DO UPDATE SET price = excluded.price
    `).run(showId, req.params.sector, price);
  }
  res.json({ updated: true });
});

app.get('/api/admin/shows/:showId/pricing', adminOnly, (req, res) => {
  const showId = parsePositiveId(req.params.showId);
  if (!showId || !getShow(showId)) fail(404, 'Az előadás nem található.');
  res.json({
    sectors: db.prepare('SELECT sector, price FROM show_sector_prices WHERE show_id = ?').all(showId),
  });
});

app.put('/api/admin/shows/:showId/seats/:seatId', adminOnly, (req, res) => {
  const showId = parsePositiveId(req.params.showId);
  if (!showId) fail(400, 'Érvénytelen előadásazonosító.');
  const show = getShow(showId);
  if (!show) fail(404, 'Az előadás nem található.');
  const seat = db.prepare('SELECT id FROM room_seats WHERE id = ? AND room_id = ?').get(req.params.seatId, show.roomId);
  if (!seat) fail(404, 'A szék nem található ebben a teremben.');
  const occupied = db.prepare(`
    SELECT 1 FROM reservation_seats rs
    JOIN reservations r ON r.id = rs.reservation_id
    WHERE r.show_id = ? AND rs.seat_id = ? AND r.status IN ('reserved', 'payment_pending', 'paid')
  `).get(showId, seat.id);
  if (occupied && req.body.blocked) fail(409, 'Lefoglalt vagy eladott széket nem lehet letiltani.');
  const price = req.body.price === null || req.body.price === '' ? null : Number(req.body.price);
  if (price !== null && (!Number.isInteger(price) || price < 0)) fail(400, 'Az ár érvénytelen.');
  db.prepare(`
    INSERT INTO show_seat_settings (show_id, seat_id, price, blocked) VALUES (?, ?, ?, ?)
    ON CONFLICT(show_id, seat_id) DO UPDATE SET price = excluded.price, blocked = excluded.blocked
  `).run(showId, seat.id, price, req.body.blocked ? 1 : 0);
  res.json({ updated: true });
});

app.post('/api/admin/users', adminOnly, async (req, res) => {
  const { name, email, password, role } = req.body;
  requireFields(req.body, ['name', 'email', 'password']);
  if (!['admin', 'cashier'].includes(role)) fail(400, 'A felhasználói szerepkör érvénytelen.');
  if (password.length < 8) fail(400, 'A jelszónak legalább 8 karakteresnek kell lennie.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Adj meg érvényes e-mail-címet.');
  try {
    const result = await db.prepare(`
      INSERT INTO users (name, email, password_hash, role, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(name.trim(), email.trim().toLowerCase(), await bcrypt.hash(password, 10), role, new Date().toISOString());
    res.status(201).json({ id: Number(result.lastInsertRowid) });
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') fail(409, 'Ezzel az e-mail-címmel már létezik fiók.');
    throw error;
  }
});

app.patch('/api/admin/users/:userId', adminOnly, (req, res) => {
  const userId = parsePositiveId(req.params.userId);
  if (!userId) fail(400, 'Érvénytelen felhasználóazonosító.');
  const { active, role, name, email } = req.body;
  if (typeof active !== 'boolean' || !['admin', 'cashier'].includes(role) || !isText(name) || !isText(email)) {
    fail(400, 'A szerepkör vagy az aktív állapot érvénytelen.');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Adj meg érvényes e-mail-címet.');
  if (Number(req.user.sub) === userId && (!active || role !== 'admin')) {
    fail(400, 'A saját adminisztrátori jogosultságodat nem módosíthatod.');
  }
  const currentUser = db.prepare('SELECT role, active FROM users WHERE id = ?').get(userId);
  if (!currentUser) fail(404, 'A felhasználó nem található.');
  if (currentUser.role === 'admin' && currentUser.active && (role !== 'admin' || !active)) {
    const activeAdmins = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND active = 1").get().count;
    if (activeAdmins <= 1) fail(409, 'Legalább egy aktív adminisztrátori fióknak maradnia kell.');
  }
  const result = db.prepare(`
    UPDATE users SET name = ?, email = ?, role = ?, active = ? WHERE id = ?
  `).run(name.trim(), email.trim().toLowerCase(), role, active ? 1 : 0, userId);
  if (!result.changes) fail(404, 'A felhasználó nem található.');
  res.json({ updated: true });
});

app.use((error, _req, res, _next) => {
  if (error instanceof multer.MulterError) {
    const message = error.code === 'LIMIT_FILE_SIZE' ? 'A plakát legfeljebb 5 MB lehet.' : 'A plakát feltöltése nem sikerült.';
    return res.status(400).json({ error: message });
  }
  if (error instanceof HttpError) return res.status(error.status).json({ error: error.message });
  console.error(error);
  return res.status(500).json({ error: 'Váratlan szerverhiba történt.' });
});

app.listen(port, () => {
  console.log(`Vigadó API listening on http://localhost:${port}`);
});
