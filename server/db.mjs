import bcrypt from 'bcryptjs';
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const databasePath = resolve(here, process.env.DATABASE_PATH ?? './data/vigado.sqlite');
mkdirSync(dirname(databasePath), { recursive: true });

export const db = new Database(databasePath);
db.pragma('foreign_keys = ON');
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS venues (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    address TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS rooms (
    id INTEGER PRIMARY KEY,
    venue_id INTEGER NOT NULL REFERENCES venues(id),
    name TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS room_seats (
    id TEXT PRIMARY KEY,
    room_id INTEGER NOT NULL REFERENCES rooms(id),
    row_label TEXT NOT NULL,
    seat_number INTEGER NOT NULL,
    sector TEXT NOT NULL,
    UNIQUE(room_id, row_label, seat_number)
  );
  CREATE TABLE IF NOT EXISTS films (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    genre TEXT NOT NULL,
    duration_minutes INTEGER NOT NULL,
    description TEXT NOT NULL,
    poster_url TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS shows (
    id INTEGER PRIMARY KEY,
    film_id INTEGER NOT NULL REFERENCES films(id),
    room_id INTEGER NOT NULL REFERENCES rooms(id),
    starts_at TEXT NOT NULL,
    base_price INTEGER NOT NULL CHECK(base_price >= 0),
    active INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS show_sector_prices (
    show_id INTEGER NOT NULL REFERENCES shows(id) ON DELETE CASCADE,
    sector TEXT NOT NULL,
    price INTEGER NOT NULL CHECK(price >= 0),
    PRIMARY KEY(show_id, sector)
  );
  CREATE TABLE IF NOT EXISTS show_seat_settings (
    show_id INTEGER NOT NULL REFERENCES shows(id) ON DELETE CASCADE,
    seat_id TEXT NOT NULL REFERENCES room_seats(id),
    price INTEGER CHECK(price IS NULL OR price >= 0),
    blocked INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(show_id, seat_id)
  );
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('admin', 'cashier')),
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS reservations (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    show_id INTEGER NOT NULL REFERENCES shows(id),
    guest_name TEXT NOT NULL,
    guest_email TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('reserved', 'payment_pending', 'paid', 'cancelled', 'expired')),
    channel TEXT NOT NULL CHECK(channel IN ('online', 'box-office')),
    created_at TEXT NOT NULL,
    hold_expires_at TEXT,
    stripe_session_id TEXT UNIQUE
  );
  CREATE TABLE IF NOT EXISTS reservation_seats (
    reservation_id TEXT NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
    seat_id TEXT NOT NULL REFERENCES room_seats(id),
    price INTEGER NOT NULL CHECK(price >= 0),
    PRIMARY KEY(reservation_id, seat_id)
  );
  CREATE TABLE IF NOT EXISTS tickets (
    id TEXT PRIMARY KEY,
    reservation_id TEXT NOT NULL REFERENCES reservations(id),
    seat_id TEXT NOT NULL REFERENCES room_seats(id),
    ticket_code TEXT NOT NULL UNIQUE,
    price INTEGER NOT NULL CHECK(price >= 0),
    created_at TEXT NOT NULL,
    UNIQUE(reservation_id, seat_id)
  );
  CREATE INDEX IF NOT EXISTS reservations_show_status_idx ON reservations(show_id, status);
  CREATE INDEX IF NOT EXISTS reservations_created_idx ON reservations(created_at);
`);

function seed() {
  if (process.env.NODE_ENV === 'production' || process.env.SEED_DEMO_DATA === 'false') return;
  const addVenue = db.prepare('INSERT OR IGNORE INTO venues (id, name, address) VALUES (?, ?, ?)');
  addVenue.run(1, 'Kisújszállási Vigadó', '5310 Kisújszállás, Szabadság tér 7.');
  addVenue.run(2, 'Vigadó Kamaraterem', '5310 Kisújszállás, Kálvin utca 4.');

  const addRoom = db.prepare('INSERT OR IGNORE INTO rooms (id, venue_id, name) VALUES (?, ?, ?)');
  addRoom.run(1, 1, 'Nagyterem');
  addRoom.run(2, 1, 'Kisterem');
  addRoom.run(3, 2, 'Kamaraterem');

  const addSeat = db.prepare('INSERT OR IGNORE INTO room_seats (id, room_id, row_label, seat_number, sector) VALUES (?, ?, ?, ?, ?)');
  for (const roomId of [1, 2, 3]) {
    for (const row of ['A', 'B', 'C', 'D']) {
      for (let number = 1; number <= 8; number += 1) {
        const sector = row === 'A' || row === 'B' ? 'Erkély' : 'Földszint';
        addSeat.run(`${roomId}-${row}-${number}`, roomId, row, number, sector);
      }
    }
  }

  const addFilm = db.prepare(
    'INSERT OR IGNORE INTO films (id, title, genre, duration_minutes, description, poster_url) VALUES (?, ?, ?, ?, ?, ?)',
  );
  addFilm.run(1, 'Az utolsó nyár', 'Dráma', 108, 'Egy folyóparti kisvárosban három régi barát újra egymásra talál.', '');
  addFilm.run(2, 'Kisvárosi fények', 'Vígjáték', 96, 'Könnyed történet váratlan találkozásokról és újrakezdésről.', '');
  addFilm.run(3, 'Űrjárat', 'Kaland', 124, 'Egy fiatal legénység első útja messzebbre vezet, mint tervezték.', '');
  addFilm.run(4, 'Vigadó koncertest', 'Élő koncert', 90, 'Akusztikus est helyi zenészekkel a Vigadó színpadán.', '');

  const addShow = db.prepare(`
    INSERT INTO shows (id, film_id, room_id, starts_at, base_price)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET starts_at = excluded.starts_at
    WHERE shows.starts_at <= ? AND NOT EXISTS (
      SELECT 1 FROM reservations
      WHERE reservations.show_id = shows.id
        AND reservations.status IN ('reserved', 'payment_pending', 'paid')
    )
  `);
  const now = new Date();
  const showTimes = [
    [1, 1, 0, 18, 30, 2500],
    [2, 2, 0, 20, 15, 2200],
    [3, 3, 1, 17, 0, 2800],
    [4, 3, 2, 19, 0, 3500],
    [1, 2, 1, 16, 30, 2500],
    [2, 3, 2, 18, 0, 2600],
  ];
  showTimes.forEach(([filmId, roomId, dayOffset, hour, minute, price], index) => {
    const starts = new Date(now);
    starts.setDate(starts.getDate() + dayOffset);
    starts.setHours(hour, minute, 0, 0);
    if (starts <= now) starts.setDate(starts.getDate() + 1);
    addShow.run(index + 1, filmId, roomId, starts.toISOString(), price, now.toISOString());
  });

  const passwordHash = bcrypt.hashSync('vigado123', 10);
  const addUser = db.prepare(
    'INSERT OR IGNORE INTO users (name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)',
  );
  addUser.run('Vigadó admin', 'admin@vigado.local', passwordHash, 'admin', new Date().toISOString());
  addUser.run('Pénztáros minta', 'penztar@vigado.local', passwordHash, 'cashier', new Date().toISOString());
}

seed();

export function expirePaymentHolds() {
  db.prepare(`
    UPDATE reservations
    SET status = 'expired'
    WHERE status = 'payment_pending' AND hold_expires_at <= ?
  `).run(new Date().toISOString());
}
