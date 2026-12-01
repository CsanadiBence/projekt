import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const serverDirectory = path.dirname(fileURLToPath(import.meta.url));
const databaseDirectory = await mkdtemp(path.join(os.tmpdir(), 'vigado-api-test-'));
const databasePath = path.join(databaseDirectory, 'test.sqlite');
const portProbe = net.createServer();
await new Promise((resolve, reject) => {
  portProbe.once('error', reject);
  portProbe.listen(0, '127.0.0.1', resolve);
});
const port = portProbe.address().port;
await new Promise((resolve, reject) => portProbe.close(error => error ? reject(error) : resolve()));

const baseUrl = `http://127.0.0.1:${port}/api`;
let processHandle;
let output = '';
let adminToken;
let cashierToken;
let showId;

async function call(endpoint, { method = 'GET', token, body } = {}) {
  const response = await fetch(`${baseUrl}${endpoint}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

async function login(email) {
  const result = await call('/auth/login', {
    method: 'POST',
    body: { email, password: 'vigado123' },
  });
  assert.equal(result.status, 200);
  return result.body.token;
}

before(async () => {
  processHandle = spawn(process.execPath, ['index.mjs'], {
    cwd: serverDirectory,
    env: {
      ...process.env,
      PORT: String(port),
      CLIENT_ORIGIN: 'http://localhost:4201',
      JWT_SECRET: 'api-tests-use-a-separate-ephemeral-secret',
      DATABASE_PATH: databasePath,
      STRIPE_SECRET_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  processHandle.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
  processHandle.stderr.setEncoding('utf8').on('data', chunk => { output += chunk; });

  const started = Date.now();
  while (Date.now() - started < 15_000) {
    if (processHandle.exitCode !== null) throw new Error(`The API exited during startup:\n${output}`);
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) break;
    } catch {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  const health = await fetch(`${baseUrl}/health`).catch(() => null);
  assert.equal(health?.status, 200, `The API failed to start:\n${output}`);
  adminToken = await login('admin@vigado.local');
  cashierToken = await login('penztar@vigado.local');
  const showsResponse = await call('/shows');
  assert.equal(showsResponse.status, 200);
  showId = showsResponse.body[0].id;
});

after(async () => {
  if (processHandle && processHandle.exitCode === null) {
    const exited = once(processHandle, 'exit');
    processHandle.kill();
    await exited;
  }
  await rm(databaseDirectory, { recursive: true, force: true });
});

test('enforces access tokens and staff roles on server routes', async () => {
  assert.equal((await call('/admin/overview')).status, 401);
  assert.equal((await call('/admin/overview', { token: cashierToken })).status, 403);
  assert.equal((await call('/cashier/reservations', { token: cashierToken })).status, 200);
});

test('prevents two customers reserving the same seat at the same time', async () => {
  const seats = await call(`/shows/${showId}/seats`);
  const seat = seats.body.find(item => item.row === 'A' && item.number === 1);
  const [first, second] = await Promise.all(['one', 'two'].map(name => call('/public/orders', {
    method: 'POST',
    body: {
      showId,
      seatIds: [seat.id],
      guestName: `Test customer ${name}`,
      guestEmail: `${name}@example.hu`,
      mode: 'reserve',
    },
  })));
  assert.deepEqual([first.status, second.status].sort(), [201, 409]);
});

test('applies base, sector and individual prices in order and blocks a disabled seat', async () => {
  const response = await call(`/shows/${showId}/seats`);
  const seat = response.body.find(item => item.row === 'C' && item.number === 1);
  assert.equal(seat.price > 0, true);

  assert.equal((await call(`/admin/shows/${showId}/sectors/${encodeURIComponent(seat.sector)}/pricing`, {
    method: 'PUT',
    token: adminToken,
    body: { price: 4200 },
  })).status, 200);
  let updated = await call(`/shows/${showId}/seats`);
  assert.equal(updated.body.find(item => item.id === seat.id).price, 4200);

  assert.equal((await call(`/admin/shows/${showId}/seats/${seat.id}`, {
    method: 'PUT',
    token: adminToken,
    body: { price: 5100, blocked: false },
  })).status, 200);
  updated = await call(`/shows/${showId}/seats`);
  assert.equal(updated.body.find(item => item.id === seat.id).price, 5100);

  assert.equal((await call(`/admin/shows/${showId}/seats/${seat.id}`, {
    method: 'PUT',
    token: adminToken,
    body: { price: 5100, blocked: true },
  })).status, 200);
  updated = await call(`/shows/${showId}/seats`);
  assert.equal(updated.body.find(item => item.id === seat.id).status, 'blocked');
  assert.equal((await call('/cashier/orders', {
    method: 'POST',
    token: cashierToken,
    body: { showId, seatIds: [seat.id], guestName: 'Blocked seat', guestEmail: 'blocked@example.hu', mode: 'sell' },
  })).status, 409);
});

test('creates configurable venues and rooms and prevents unsafe room-layout changes', async () => {
  const venue = await call('/admin/venues', {
    method: 'POST',
    token: adminToken,
    body: { name: 'API test venue', address: 'Example utca 1.' },
  });
  assert.equal(venue.status, 201);
  const room = await call(`/admin/venues/${venue.body.id}/rooms`, {
    method: 'POST',
    token: adminToken,
    body: { name: 'Test room', rowCount: 3, seatsPerRow: 5, frontSector: 'Front', rearSector: 'Rear' },
  });
  assert.equal(room.status, 201);

  const layout = await call(`/admin/rooms/${room.body.id}`, {
    method: 'PATCH',
    token: adminToken,
    body: {
      venueId: venue.body.id,
      name: 'Updated test room',
      rowCount: 2,
      seatsPerRow: 4,
      frontSector: 'Balcony',
      rearSector: 'Stalls',
    },
  });
  assert.equal(layout.status, 200);
  assert.equal((await call('/admin/venues/not-an-id/rooms', {
    method: 'POST',
    token: adminToken,
    body: { name: 'Invalid room', rowCount: 3, seatsPerRow: 5, frontSector: 'Front', rearSector: 'Rear' },
  })).status, 400);

  const nextShow = await call('/admin/shows', {
    method: 'POST',
    token: adminToken,
    body: {
      filmId: 1,
      roomId: room.body.id,
      startsAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      basePrice: 2500,
    },
  });
  assert.equal(nextShow.status, 201);
  assert.equal((await call(`/shows/${nextShow.body.id}/seats`)).body.length, 8);

  const hold = await call('/public/orders', {
    method: 'POST',
    body: {
      showId: nextShow.body.id,
      seatIds: [`${room.body.id}-A-1`],
      guestName: 'Room layout customer',
      guestEmail: 'layout@example.hu',
      mode: 'reserve',
    },
  });
  assert.equal(hold.status, 201);
  assert.equal((await call(`/admin/rooms/${room.body.id}`, {
    method: 'PATCH',
    token: adminToken,
    body: {
      venueId: venue.body.id,
      name: 'Unsafe layout',
      rowCount: 4,
      seatsPerRow: 8,
      frontSector: 'Front',
      rearSector: 'Rear',
    },
  })).status, 409);
});

test('sells tickets at the counter and issues tickets for online reservations only once', async () => {
  let seats = await call(`/shows/${showId}/seats`);
  const walkInSeat = seats.body.find(item => item.row === 'A' && item.number === 2);
  const sale = await call('/cashier/orders', {
    method: 'POST',
    token: cashierToken,
    body: { showId, seatIds: [walkInSeat.id], guestName: 'Box office guest', guestEmail: 'counter@example.hu', mode: 'sell' },
  });
  assert.equal(sale.status, 201);
  assert.equal(sale.body.status, 'paid');
  assert.ok(sale.body.seats[0].ticketCode);

  const freeSeat = (await call(`/shows/${showId}/seats`)).body.find(item => item.status === 'free');
  const booking = await call('/public/orders', {
    method: 'POST',
    body: {
      showId,
      seatIds: [freeSeat.id],
      guestName: 'Online guest',
      guestEmail: 'online@example.hu',
      mode: 'reserve',
    },
  });
  assert.equal(booking.status, 201);
  assert.ok((await call('/cashier/reservations', { token: cashierToken })).body.some(item => item.id === booking.body.id));

  const issued = await call(`/cashier/reservations/${booking.body.id}/sell`, {
    method: 'POST',
    token: cashierToken,
    body: {},
  });
  assert.equal(issued.status, 200);
  assert.equal(issued.body.status, 'paid');
  assert.ok(issued.body.seats[0].ticketCode);
  assert.equal((await call(`/cashier/reservations/${booking.body.id}/sell`, {
    method: 'POST',
    token: cashierToken,
    body: {},
  })).status, 409);
});

test('revokes an existing staff token as soon as the account is deactivated', async () => {
  const overview = await call('/admin/overview', { token: adminToken });
  const cashier = overview.body.users.find(user => user.role === 'cashier');
  assert.ok(cashier);
  assert.equal((await call(`/admin/users/${cashier.id}`, {
    method: 'PATCH',
    token: adminToken,
    body: { ...cashier, active: false },
  })).status, 200);
  assert.equal((await call('/cashier/reservations', { token: cashierToken })).status, 401);
});
