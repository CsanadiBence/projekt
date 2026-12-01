import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';

export type SeatStatus = 'free' | 'reserved' | 'sold' | 'blocked';

export interface Seat {
  id: string;
  row: string;
  number: number;
  sector: string;
  price: number;
  customPrice: number | null;
  status: SeatStatus;
}

export interface Show {
  id: number;
  startsAt: string;
  basePrice: number;
  filmId: number;
  title: string;
  genre: string;
  durationMinutes: number;
  description: string;
  posterUrl: string;
  roomId: number;
  roomName: string;
  venueId: number;
  venueName: string;
  venueAddress: string;
  seatCount?: number;
}

export interface ReservationSeat {
  id: string;
  row: string;
  number: number;
  sector?: string;
  price: number;
  ticketCode?: string;
}

export interface Reservation {
  id: string;
  code: string;
  guestName: string;
  guestEmail: string;
  status: string;
  channel: string;
  createdAt: string;
  holdExpiresAt?: string | null;
  showId: number;
  startsAt: string;
  filmTitle: string;
  roomName: string;
  venueName: string;
  seats: ReservationSeat[];
  total: number;
}

export interface ReservationSummary {
  id: string;
  code: string;
  guestName: string;
  guestEmail: string;
  status: string;
  channel: string;
  createdAt: string;
  showId: number;
  startsAt: string;
  filmTitle: string;
  roomName: string;
  venueId: number;
  venueName: string;
  total: number;
  seats: string;
}

export interface StaffUser {
  id: number;
  name: string;
  email: string;
  role: 'admin' | 'cashier';
  active: number;
}

export interface Meta {
  venues: { id: number; name: string; address: string }[];
  rooms: {
    id: number;
    venueId: number;
    name: string;
    rowCount: number;
    seatsPerRow: number;
  }[];
  films: {
    id: number;
    title: string;
    genre: string;
    durationMinutes: number;
    description: string;
    posterUrl: string;
  }[];
  paymentEnabled: boolean;
}

export interface AdminOverview {
  shows: Show[];
  reservations: ReservationSummary[];
  users: StaffUser[];
  stats: { reservationCount: number; ticketsSold: number; revenue: number };
}

export interface Session {
  token: string;
  user: { id: number; name: string; email: string; role: 'admin' | 'cashier' };
}

@Injectable({ providedIn: 'root' })
export class ApiService {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = '/api';
  private readonly tokenKey = 'vigado-session';

  get token(): string | null {
    return localStorage.getItem(this.tokenKey);
  }

  private headers(): HttpHeaders {
    const token = this.token;
    return token ? new HttpHeaders({ Authorization: `Bearer ${token}` }) : new HttpHeaders();
  }

  private get<T>(path: string): Promise<T> {
    return firstValueFrom(this.http.get<T>(`${this.baseUrl}${path}`, { headers: this.headers() }));
  }

  private post<T>(path: string, body: unknown): Promise<T> {
    return firstValueFrom(this.http.post<T>(`${this.baseUrl}${path}`, body, { headers: this.headers() }));
  }

  private put<T>(path: string, body: unknown): Promise<T> {
    return firstValueFrom(this.http.put<T>(`${this.baseUrl}${path}`, body, { headers: this.headers() }));
  }

  private patch<T>(path: string, body: unknown): Promise<T> {
    return firstValueFrom(this.http.patch<T>(`${this.baseUrl}${path}`, body, { headers: this.headers() }));
  }

  getMeta(): Promise<Meta> {
    return this.get('/meta');
  }

  getShows(): Promise<Show[]> {
    return this.get('/shows');
  }

  getSeats(showId: number): Promise<Seat[]> {
    return this.get(`/shows/${showId}/seats`);
  }

  async login(email: string, password: string): Promise<Session> {
    const session = await this.post<Session>('/auth/login', { email, password });
    localStorage.setItem(this.tokenKey, session.token);
    return session;
  }

  clearSession(): void {
    localStorage.removeItem(this.tokenKey);
  }

  getCurrentUser(): Promise<Session['user']> {
    return this.get('/auth/me');
  }

  createOnlineOrder(data: {
    showId: number;
    seatIds: string[];
    guestName: string;
    guestEmail: string;
    mode: 'reserve' | 'pay';
  }): Promise<Reservation | { reservationId: string; checkoutUrl: string }> {
    return this.post('/public/orders', data);
  }

  confirmPayment(sessionId: string): Promise<Reservation> {
    return this.post('/public/payments/confirm', { sessionId });
  }

  cancelPayment(reservationId: string): Promise<{ cancelled: boolean }> {
    return this.post('/public/payments/cancel', { reservationId });
  }

  getAdminOverview(): Promise<AdminOverview> {
    return this.get('/admin/overview');
  }

  getSectorPrices(showId: number): Promise<{ sectors: { sector: string; price: number }[] }> {
    return this.get(`/admin/shows/${showId}/pricing`);
  }

  getSales(filters: { from?: string; to?: string; venueId?: number; showId?: number }): Promise<ReservationSummary[]> {
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([key, value]) => {
      if (value !== undefined && value !== '') params.set(key, String(value));
    });
    const query = params.size ? `?${params.toString()}` : '';
    return this.get(`/admin/sales${query}`);
  }

  getStaffReservations(): Promise<ReservationSummary[]> {
    return this.get('/cashier/reservations');
  }

  createFilm(data: {
    title: string;
    genre: string;
    durationMinutes: number;
    description: string;
  }): Promise<{ id: number }> {
    return this.post('/admin/films', data);
  }

  uploadPoster(filmId: number, file: File): Promise<{ posterUrl: string }> {
    const body = new FormData();
    body.append('poster', file);
    return firstValueFrom(this.http.post<{ posterUrl: string }>(
      `${this.baseUrl}/admin/films/${filmId}/poster`,
      body,
      { headers: this.headers() },
    ));
  }

  updateFilm(filmId: number, data: {
    title: string;
    genre: string;
    durationMinutes: number;
    description: string;
  }): Promise<{ updated: boolean }> {
    return this.put(`/admin/films/${filmId}`, data);
  }

  createShow(data: { filmId: number; roomId: number; startsAt: string; basePrice: number }): Promise<{ id: number }> {
    return this.post('/admin/shows', data);
  }

  updateShow(showId: number, data: { startsAt: string; basePrice: number }): Promise<{ updated: boolean }> {
    return this.patch(`/admin/shows/${showId}`, data);
  }

  archiveShow(showId: number): Promise<{ archived: boolean }> {
    return this.post(`/admin/shows/${showId}/archive`, {});
  }

  createVenue(data: { name: string; address: string }): Promise<{ id: number }> {
    return this.post('/admin/venues', data);
  }

  updateVenue(venue: { id: number; name: string; address: string }): Promise<{ updated: boolean }> {
    return this.patch(`/admin/venues/${venue.id}`, { name: venue.name, address: venue.address });
  }

  createRoom(data: {
    venueId: number;
    name: string;
    rowCount: number;
    seatsPerRow: number;
    frontSector: string;
    rearSector: string;
  }): Promise<{ id: number }> {
    return this.post(`/admin/venues/${data.venueId}/rooms`, data);
  }

  updateRoom(data: {
    id: number;
    venueId: number;
    name: string;
    rowCount: number;
    seatsPerRow: number;
    frontSector: string;
    rearSector: string;
  }): Promise<{ updated: boolean }> {
    return this.patch(`/admin/rooms/${data.id}`, data);
  }

  updateSeat(showId: number, seat: Seat, blocked = seat.status === 'blocked'): Promise<{ updated: boolean }> {
    return this.put(`/admin/shows/${showId}/seats/${encodeURIComponent(seat.id)}`, {
      price: seat.customPrice,
      blocked,
    });
  }

  updateSectorPrice(showId: number, sector: string, price: number | null): Promise<{ updated: boolean }> {
    return this.put(
      `/admin/shows/${showId}/sectors/${encodeURIComponent(sector)}/pricing`,
      { price },
    );
  }

  createUser(data: { name: string; email: string; password: string; role: 'admin' | 'cashier' }): Promise<{ id: number }> {
    return this.post('/admin/users', data);
  }

  updateUser(user: StaffUser): Promise<{ updated: boolean }> {
    return this.patch(`/admin/users/${user.id}`, {
      name: user.name,
      email: user.email,
      role: user.role,
      active: Boolean(user.active),
    });
  }

  createCashierOrder(data: {
    showId: number;
    seatIds: string[];
    guestName: string;
    guestEmail: string;
    mode: 'reserve' | 'sell';
  }): Promise<Reservation> {
    return this.post('/cashier/orders', data);
  }

  issueTicket(reservationId: string): Promise<Reservation> {
    return this.post(`/cashier/reservations/${reservationId}/sell`, {});
  }
}
