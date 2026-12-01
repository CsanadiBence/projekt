import { CommonModule } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AdminOverview, ApiService, Meta, Reservation, ReservationSummary, Seat, Show, StaffUser } from './api.service';

type Page = 'schedule' | 'admin' | 'cashier';
type AdminSection = 'overview' | 'shows' | 'accounts' | 'sales';

@Component({
  selector: 'app-root',
  imports: [CommonModule, FormsModule],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App implements OnInit {
  private readonly api = inject(ApiService);

  readonly page = signal<Page>('schedule');
  readonly adminSection = signal<AdminSection>('overview');
  readonly currentUser = signal<{ id: number; name: string; email: string; role: 'admin' | 'cashier' } | null>(null);
  readonly shows = signal<Show[]>([]);
  readonly meta = signal<Meta | null>(null);
  readonly selectedVenue = signal('all');
  readonly searchText = signal('');
  readonly selectedShow = signal<Show | null>(null);
  readonly seats = signal<Seat[]>([]);
  readonly selectedSeatIds = signal<string[]>([]);
  readonly bookingNotice = signal<Reservation | null>(null);
  readonly overview = signal<AdminOverview | null>(null);
  readonly adminShowId = signal<number | null>(null);
  readonly adminSeats = signal<Seat[]>([]);
  readonly adminSeatId = signal<string | null>(null);
  readonly adminSectorPrices = signal<Record<string, number | null>>({});
  readonly venueDrafts = signal<Record<number, { name: string; address: string }>>({});
  readonly editRoomId = signal<number | null>(null);
  readonly editFilmId = signal<number | null>(null);
  readonly sales = signal<ReservationSummary[]>([]);
  readonly cashierSeats = signal<Seat[]>([]);
  readonly cashierShowId = signal<number | null>(null);
  readonly cashierSeatIds = signal<string[]>([]);
  readonly cashierReservations = signal<ReservationSummary[]>([]);
  readonly cashierReceipt = signal<Reservation | null>(null);
  readonly busy = signal(false);
  readonly alert = signal<{ text: string; kind: 'success' | 'error' } | null>(null);

  readonly filteredShows = computed(() => {
    const needle = this.searchText().trim().toLocaleLowerCase('hu');
    const venueId = this.selectedVenue();
    return this.shows().filter(show =>
      (venueId === 'all' || String(show.venueId) === venueId)
      && (!needle || `${show.title} ${show.genre} ${show.venueName} ${show.roomName}`.toLocaleLowerCase('hu').includes(needle)),
    );
  });
  readonly selectedSeats = computed(() => this.seats().filter(seat => this.selectedSeatIds().includes(seat.id)));
  readonly selectedTotal = computed(() => this.selectedSeats().reduce((total, seat) => total + seat.price, 0));
  readonly selectedSeatLabels = computed(() => this.selectedSeats().map(seat => `${seat.row}${seat.number}`).join(', '));
  readonly seatRows = computed(() => groupRows(this.seats()));
  readonly adminSeatRows = computed(() => groupRows(this.adminSeats()));
  readonly cashierSeatRows = computed(() => groupRows(this.cashierSeats()));
  readonly selectedAdminShow = computed(() => this.overview()?.shows.find(show => show.id === this.adminShowId()) ?? null);
  readonly selectedAdminSeat = computed(() => this.adminSeats().find(seat => seat.id === this.adminSeatId()) ?? null);
  readonly cashierShow = computed(() => this.shows().find(show => show.id === this.cashierShowId()) ?? null);
  readonly cashierSelectedSeats = computed(() => this.cashierSeats().filter(seat => this.cashierSeatIds().includes(seat.id)));
  readonly cashierTotal = computed(() => this.cashierSelectedSeats().reduce((total, seat) => total + seat.price, 0));
  readonly cashierOpenReservations = computed(() => this.cashierReservations().filter(item => item.status === 'reserved'));
  readonly newShowVenueId = signal('1');
  readonly newShowRoomId = signal('1');
  readonly roomsForVenue = computed(() => {
    const venueId = Number(this.newShowVenueId());
    return (this.meta()?.rooms ?? []).filter(room => room.venueId === venueId);
  });

  guestName = '';
  guestEmail = '';
  loginEmail = 'admin@vigado.local';
  loginPassword = 'vigado123';
  filmTitle = '';
  filmGenre = 'Dráma';
  filmDuration = 100;
  filmDescription = '';
  filmPoster: File | null = null;
  filmForPosterId = '';
  editFilmTitle = '';
  editFilmGenre = '';
  editFilmDuration = 100;
  editFilmDescription = '';
  newShowFilmId = '';
  newShowStartsAt = '';
  newShowBasePrice = 2500;
  editShowStartsAt = '';
  editShowBasePrice = 2500;
  newVenueName = '';
  newVenueAddress = '';
  newRoomVenueId = '1';
  newRoomName = '';
  newRoomRows = 6;
  newRoomSeatsPerRow = 8;
  newRoomFrontSector = 'Erkély';
  newRoomRearSector = 'Földszint';
  editRoomName = '';
  editRoomRows = 4;
  editRoomSeatsPerRow = 8;
  editRoomFrontSector = 'Erkély';
  editRoomRearSector = 'Földszint';
  newStaffName = '';
  newStaffEmail = '';
  newStaffPassword = '';
  newStaffRole: 'admin' | 'cashier' = 'cashier';
  selectedSector = 'Erkély';
  sectorPriceDraft: number | null = null;
  adminDateFrom = '';
  adminDateTo = '';
  adminVenueFilter = '';
  adminShowFilter = '';
  cashierGuestName = '';
  cashierGuestEmail = '';
  cashierMode: 'reserve' | 'sell' = 'sell';

  ngOnInit(): void {
    void this.loadInitial();
    void this.processPaymentReturn();
    if (this.api.token) {
      void this.restoreSession();
    }
  }

  private async loadInitial(): Promise<void> {
    try {
      const [meta, shows] = await Promise.all([this.api.getMeta(), this.api.getShows()]);
      this.meta.set(meta);
      this.venueDrafts.set(Object.fromEntries(meta.venues.map(venue => [
        venue.id,
        { name: venue.name, address: venue.address },
      ])));
      this.shows.set(shows);
      if (!this.newShowStartsAt) this.newShowStartsAt = this.defaultShowTime();
    } catch (error) {
      this.notify(errorMessage(error, 'Nem érhető el a szerver. Indítsd el az API-t, majd töltsd újra az oldalt.'), 'error');
    }
  }

  private async restoreSession(): Promise<void> {
    try {
      const user = await this.api.getCurrentUser();
      this.currentUser.set(user);
      this.page.set(user.role === 'admin' ? 'admin' : 'cashier');
      await this.loadStaffWorkspace();
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.status === 401) {
        this.api.clearSession();
        this.currentUser.set(null);
        return;
      }
      this.notify(errorMessage(error, 'A munkamenetet nem sikerült ellenőrizni.'), 'error');
    }
  }

  private async processPaymentReturn(): Promise<void> {
    const params = new URLSearchParams(window.location.search);
    const status = params.get('payment');
    if (status === 'success') {
      const sessionId = params.get('session_id');
      if (sessionId) {
        try {
          const reservation = await this.api.confirmPayment(sessionId);
          this.bookingNotice.set(reservation);
          this.notify('A fizetés sikeres, a jegyek elkészültek.', 'success');
          await this.refreshPublicData();
        } catch (error) {
          this.notify(errorMessage(error, 'A fizetés visszaigazolása nem sikerült.'), 'error');
        }
      }
    } else if (status === 'cancelled') {
      const reservationId = params.get('reservation_id');
      if (reservationId) {
        try {
          await this.api.cancelPayment(reservationId);
          this.notify('A fizetés megszakadt. A helyeket újra szabaddá tettük.', 'success');
        } catch (error) {
          this.notify(errorMessage(error, 'A fizetés megszakítását nem sikerült rögzíteni.'), 'error');
        }
      }
    }
    if (status) window.history.replaceState({}, document.title, window.location.pathname);
  }

  setPage(page: Page): void {
    this.page.set(page);
    this.bookingNotice.set(null);
    this.alert.set(null);
    if (page === 'admin' && this.currentUser()?.role === 'admin') void this.loadAdmin();
    if (page === 'cashier' && this.currentUser()) void this.loadCashier();
  }

  async selectShow(show: Show): Promise<void> {
    this.selectedShow.set(show);
    this.selectedSeatIds.set([]);
    this.bookingNotice.set(null);
    try {
      this.seats.set(await this.api.getSeats(show.id));
    } catch (error) {
      this.notify(errorMessage(error, 'A terem székeit nem sikerült betölteni.'), 'error');
    }
  }

  toggleSeat(seat: Seat): void {
    if (seat.status !== 'free' && !this.selectedSeatIds().includes(seat.id)) return;
    this.selectedSeatIds.update(current =>
      current.includes(seat.id) ? current.filter(id => id !== seat.id) : [...current, seat.id],
    );
  }

  async submitOnlineOrder(mode: 'reserve' | 'pay'): Promise<void> {
    const show = this.selectedShow();
    const seatIds = this.selectedSeatIds();
    if (!show || !seatIds.length) {
      this.notify('Válassz legalább egy szabad széket.', 'error');
      return;
    }
    this.busy.set(true);
    try {
      const result = await this.api.createOnlineOrder({
        showId: show.id,
        seatIds,
        guestName: this.guestName,
        guestEmail: this.guestEmail,
        mode,
      });
      if ('checkoutUrl' in result) {
        window.location.assign(result.checkoutUrl);
        return;
      }
      this.bookingNotice.set(result);
      this.selectedSeatIds.set([]);
      this.guestName = '';
      this.guestEmail = '';
      this.notify('A foglalás elkészült. A visszaigazolást mutasd be a pénztárnál.', 'success');
      await this.refreshPublicData();
      if (this.selectedShow()) await this.selectShow(this.selectedShow()!);
    } catch (error) {
      this.notify(errorMessage(error, 'A rendelést nem sikerült rögzíteni.'), 'error');
    } finally {
      this.busy.set(false);
    }
  }

  async signIn(): Promise<void> {
    this.busy.set(true);
    try {
      const session = await this.api.login(this.loginEmail, this.loginPassword);
      this.currentUser.set(session.user);
      this.page.set(session.user.role === 'admin' ? 'admin' : 'cashier');
      this.loginPassword = '';
      this.notify(`Üdv, ${session.user.name}!`, 'success');
      await this.loadStaffWorkspace();
    } catch (error) {
      this.notify(errorMessage(error, 'A bejelentkezés nem sikerült.'), 'error');
    } finally {
      this.busy.set(false);
    }
  }

  signOut(): void {
    this.api.clearSession();
    this.currentUser.set(null);
    this.page.set('schedule');
    this.overview.set(null);
    this.notify('Sikeresen kijelentkeztél.', 'success');
  }

  async loadStaffWorkspace(): Promise<void> {
    if (this.currentUser()?.role === 'admin') await this.loadAdmin();
    else if (this.currentUser()?.role === 'cashier') await this.loadCashier();
  }

  async loadAdmin(): Promise<void> {
    try {
      const overview = await this.api.getAdminOverview();
      this.overview.set(overview);
      if (this.adminShowId() === null && overview.shows.length) {
        this.adminShowId.set(overview.shows[0].id);
      }
      if (this.adminShowId() !== null) await this.loadAdminSeats(this.adminShowId()!);
    } catch (error) {
      this.notify(errorMessage(error, 'Az adminisztrációs adatokat nem sikerült betölteni.'), 'error');
    }
  }

  async loadAdminSeats(showId: number): Promise<void> {
    this.adminSeatId.set(null);
    try {
      const [seats, pricing] = await Promise.all([
        this.api.getSeats(showId),
        this.api.getSectorPrices(showId),
      ]);
      this.adminSeats.set(seats);
      this.adminSectorPrices.set(Object.fromEntries(pricing.sectors.map(item => [item.sector, item.price])));
      this.sectorPriceDraft = this.adminSectorPrices()[this.selectedSector] ?? null;
    } catch (error) {
      this.notify(errorMessage(error, 'A terem adatait nem sikerült betölteni.'), 'error');
    }
  }

  selectSector(sector: string): void {
    this.selectedSector = sector;
    this.sectorPriceDraft = this.adminSectorPrices()[sector] ?? null;
  }

  setSectorPriceDraft(value: number | string | null): void {
    this.sectorPriceDraft = value === '' || value === null ? null : Number(value);
  }

  async chooseAdminShow(value: string): Promise<void> {
    const showId = Number(value);
    if (!Number.isInteger(showId)) return;
    this.adminShowId.set(showId);
    const show = this.overview()?.shows.find(item => item.id === showId);
    if (show) {
      this.editShowStartsAt = this.toLocalInputValue(show.startsAt);
      this.editShowBasePrice = show.basePrice;
    }
    await this.loadAdminSeats(showId);
  }

  setVenueDraft(venueId: number, field: 'name' | 'address', value: string): void {
    this.venueDrafts.update(drafts => ({
      ...drafts,
      [venueId]: { ...drafts[venueId], [field]: value },
    }));
  }

  async saveVenue(venueId: number): Promise<void> {
    const venue = this.venueDrafts()[venueId];
    if (!venue) return;
    try {
      await this.api.updateVenue({ id: venueId, ...venue });
      await this.refreshPublicData();
      this.notify('A helyszín adatai frissültek.', 'success');
    } catch (error) {
      this.notify(errorMessage(error, 'A helyszínt nem sikerült frissíteni.'), 'error');
    }
  }

  selectRoomForEditing(roomId: string): void {
    const id = Number(roomId);
    const room = this.meta()?.rooms.find(item => item.id === id);
    this.editRoomId.set(room?.id ?? null);
    if (!room) return;
    this.editRoomName = room.name;
    this.editRoomRows = room.rowCount;
    this.editRoomSeatsPerRow = room.seatsPerRow;
    this.editRoomFrontSector = 'Erkély';
    this.editRoomRearSector = 'Földszint';
  }

  async saveRoom(): Promise<void> {
    const id = this.editRoomId();
    const room = this.meta()?.rooms.find(item => item.id === id);
    if (!id || !room) return;
    try {
      await this.api.updateRoom({
        id,
        venueId: room.venueId,
        name: this.editRoomName,
        rowCount: Number(this.editRoomRows),
        seatsPerRow: Number(this.editRoomSeatsPerRow),
        frontSector: this.editRoomFrontSector,
        rearSector: this.editRoomRearSector,
      });
      await this.refreshPublicData();
      await this.loadAdmin();
      this.notify('A terem neve és székelrendezése frissült.', 'success');
    } catch (error) {
      this.notify(errorMessage(error, 'A terem módosítását nem sikerült elmenteni.'), 'error');
    }
  }

  async createFilm(): Promise<void> {
    this.busy.set(true);
    try {
      const film = await this.api.createFilm({
        title: this.filmTitle,
        genre: this.filmGenre,
        durationMinutes: Number(this.filmDuration),
        description: this.filmDescription,
      });
      if (this.filmPoster) await this.api.uploadPoster(film.id, this.filmPoster);
      this.filmTitle = '';
      this.filmDescription = '';
      this.filmPoster = null;
      this.meta.set(await this.api.getMeta());
      this.notify('A film és a plakát mentése sikerült.', 'success');
    } catch (error) {
      this.notify(errorMessage(error, 'A filmet nem sikerült elmenteni.'), 'error');
    } finally {
      this.busy.set(false);
    }
  }

  selectFilmForEditing(filmId: string): void {
    const id = Number(filmId);
    const film = this.meta()?.films.find(item => item.id === id);
    this.editFilmId.set(film?.id ?? null);
    if (!film) return;
    this.editFilmTitle = film.title;
    this.editFilmGenre = film.genre;
    this.editFilmDuration = film.durationMinutes;
    this.editFilmDescription = film.description;
  }

  async saveFilm(): Promise<void> {
    const filmId = this.editFilmId();
    if (!filmId) return;
    try {
      await this.api.updateFilm(filmId, {
        title: this.editFilmTitle,
        genre: this.editFilmGenre,
        durationMinutes: Number(this.editFilmDuration),
        description: this.editFilmDescription,
      });
      await this.refreshPublicData();
      this.notify('A film adatai frissültek.', 'success');
    } catch (error) {
      this.notify(errorMessage(error, 'A film módosítását nem sikerült elmenteni.'), 'error');
    }
  }

  selectPoster(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.filmPoster = input.files?.[0] ?? null;
  }

  async replacePoster(): Promise<void> {
    const filmId = Number(this.filmForPosterId);
    if (!filmId || !this.filmPoster) {
      this.notify('Válassz filmet és plakátképet.', 'error');
      return;
    }
    try {
      await this.api.uploadPoster(filmId, this.filmPoster);
      this.filmPoster = null;
      this.meta.set(await this.api.getMeta());
      this.notify('A plakát frissítése sikerült.', 'success');
    } catch (error) {
      this.notify(errorMessage(error, 'A plakát cseréje nem sikerült.'), 'error');
    }
  }

  async createShow(): Promise<void> {
    try {
      const show = await this.api.createShow({
        filmId: Number(this.newShowFilmId),
        roomId: Number(this.newShowRoomId()),
        startsAt: new Date(this.newShowStartsAt).toISOString(),
        basePrice: Number(this.newShowBasePrice),
      });
      this.adminShowId.set(show.id);
      this.newShowStartsAt = this.defaultShowTime();
      await this.refreshPublicData();
      const savedShow = this.shows().find(item => item.id === show.id);
      if (savedShow) {
        this.editShowStartsAt = this.toLocalInputValue(savedShow.startsAt);
        this.editShowBasePrice = savedShow.basePrice;
      }
      await this.loadAdmin();
      this.notify('Az új előadás bekerült a műsorba.', 'success');
    } catch (error) {
      this.notify(errorMessage(error, 'Az előadást nem sikerült létrehozni.'), 'error');
    }
  }

  async saveShow(): Promise<void> {
    const showId = this.adminShowId();
    if (!showId) return;
    try {
      await this.api.updateShow(showId, {
        startsAt: new Date(this.editShowStartsAt).toISOString(),
        basePrice: Number(this.editShowBasePrice),
      });
      await this.refreshPublicData();
      await this.loadAdmin();
      this.notify('Az előadás időpontja és alapára frissült.', 'success');
    } catch (error) {
      this.notify(errorMessage(error, 'Az előadás módosítását nem sikerült elmenteni.'), 'error');
    }
  }

  async archiveShow(show: Show): Promise<void> {
    if (!window.confirm(`Leveszed a műsorról: ${show.title}?`)) return;
    try {
      await this.api.archiveShow(show.id);
      this.adminShowId.set(null);
      await this.refreshPublicData();
      await this.loadAdmin();
      this.notify('Az előadást levetted az aktív műsorról.', 'success');
    } catch (error) {
      this.notify(errorMessage(error, 'Az előadást nem sikerült levenni a műsorról.'), 'error');
    }
  }

  async createVenue(): Promise<void> {
    try {
      await this.api.createVenue({ name: this.newVenueName, address: this.newVenueAddress });
      this.newVenueName = '';
      this.newVenueAddress = '';
      await this.refreshPublicData();
      this.notify('Az új helyszín bekerült a rendszerbe.', 'success');
    } catch (error) {
      this.notify(errorMessage(error, 'A helyszínt nem sikerült elmenteni.'), 'error');
    }
  }

  async createRoom(): Promise<void> {
    try {
      await this.api.createRoom({
        venueId: Number(this.newRoomVenueId),
        name: this.newRoomName,
        rowCount: Number(this.newRoomRows),
        seatsPerRow: Number(this.newRoomSeatsPerRow),
        frontSector: this.newRoomFrontSector,
        rearSector: this.newRoomRearSector,
      });
      this.newRoomName = '';
      await this.refreshPublicData();
      this.notify('A terem és a széktérkép elkészült.', 'success');
    } catch (error) {
      this.notify(errorMessage(error, 'A termet nem sikerült létrehozni.'), 'error');
    }
  }

  selectNewShowVenue(value: string): void {
    this.newShowVenueId.set(value);
    this.newShowRoomId.set(String(this.roomsForVenue()[0]?.id ?? ''));
  }

  async saveSectorPrice(): Promise<void> {
    const showId = this.adminShowId();
    if (!showId) return;
    try {
      await this.api.updateSectorPrice(showId, this.selectedSector, this.sectorPriceDraft);
      await this.loadAdminSeats(showId);
      this.notify('A szektorár mentése sikerült.', 'success');
    } catch (error) {
      this.notify(errorMessage(error, 'A szektorár mentése nem sikerült.'), 'error');
    }
  }

  async saveAdminSeat(): Promise<void> {
    const showId = this.adminShowId();
    const seat = this.selectedAdminSeat();
    if (!showId || !seat) return;
    try {
      await this.api.updateSeat(showId, seat);
      await this.loadAdminSeats(showId);
      this.notify('A szék beállításai frissültek.', 'success');
    } catch (error) {
      this.notify(errorMessage(error, 'A szék beállításait nem sikerült menteni.'), 'error');
    }
  }

  selectAdminSeat(seat: Seat): void {
    this.adminSeatId.set(seat.id);
  }

  async toggleAdminBlocked(seat: Seat): Promise<void> {
    this.adminSeats.update(seats => seats.map(item =>
      item.id === seat.id ? { ...item, status: item.status === 'blocked' ? 'free' : 'blocked' } : item,
    ));
    await this.saveAdminSeat();
  }

  setAdminSeatPrice(value: number | string | null): void {
    const seatId = this.adminSeatId();
    if (!seatId) return;
    const customPrice = value === '' || value === null ? null : Number(value);
    this.adminSeats.update(seats => seats.map(seat =>
      seat.id === seatId ? { ...seat, customPrice } : seat,
    ));
  }

  async createStaffUser(): Promise<void> {
    try {
      await this.api.createUser({
        name: this.newStaffName,
        email: this.newStaffEmail,
        password: this.newStaffPassword,
        role: this.newStaffRole,
      });
      this.newStaffName = '';
      this.newStaffEmail = '';
      this.newStaffPassword = '';
      await this.loadAdmin();
      this.notify('A munkatársi fiók létrejött.', 'success');
    } catch (error) {
      this.notify(errorMessage(error, 'A fiókot nem sikerült létrehozni.'), 'error');
    }
  }

  async updateStaffUser(user: StaffUser): Promise<void> {
    try {
      await this.api.updateUser(user);
      await this.loadAdmin();
      this.notify('A fiók beállításai frissültek.', 'success');
    } catch (error) {
      this.notify(errorMessage(error, 'A fiókot nem sikerült frissíteni.'), 'error');
    }
  }

  setStaffUserActive(user: StaffUser, event: Event): void {
    user.active = (event.target as HTMLInputElement).checked ? 1 : 0;
  }

  async filterSales(): Promise<void> {
    try {
      this.sales.set(await this.api.getSales({
        from: this.adminDateFrom ? new Date(`${this.adminDateFrom}T00:00:00`).toISOString() : undefined,
        to: this.adminDateTo ? new Date(`${this.adminDateTo}T23:59:59.999`).toISOString() : undefined,
        venueId: this.adminVenueFilter ? Number(this.adminVenueFilter) : undefined,
        showId: this.adminShowFilter ? Number(this.adminShowFilter) : undefined,
      }));
    } catch (error) {
      this.notify(errorMessage(error, 'Az értékesítési lista nem tölthető be.'), 'error');
    }
  }

  async selectCashierShow(value: string): Promise<void> {
    const showId = Number(value);
    this.cashierShowId.set(showId || null);
    this.cashierSeatIds.set([]);
    if (!showId) {
      this.cashierSeats.set([]);
      return;
    }
    try {
      this.cashierSeats.set(await this.api.getSeats(showId));
    } catch (error) {
      this.notify(errorMessage(error, 'A terem székeit nem sikerült betölteni.'), 'error');
    }
  }

  toggleCashierSeat(seat: Seat): void {
    if (seat.status !== 'free' && !this.cashierSeatIds().includes(seat.id)) return;
    this.cashierSeatIds.update(current =>
      current.includes(seat.id) ? current.filter(id => id !== seat.id) : [...current, seat.id],
    );
  }

  async loadCashier(): Promise<void> {
    try {
      const reservations = await this.api.getStaffReservations();
      this.cashierReservations.set(reservations);
      if (this.cashierShowId()) await this.selectCashierShow(String(this.cashierShowId()));
    } catch (error) {
      this.notify(errorMessage(error, 'A pénztári adatokat nem sikerült betölteni.'), 'error');
    }
  }

  async submitCashierOrder(): Promise<void> {
    const showId = this.cashierShowId();
    const seatIds = this.cashierSeatIds();
    if (!showId || !seatIds.length) {
      this.notify('Válassz előadást és legalább egy szabad széket.', 'error');
      return;
    }
    try {
      this.cashierReceipt.set(await this.api.createCashierOrder({
        showId,
        seatIds,
        guestName: this.cashierGuestName,
        guestEmail: this.cashierGuestEmail,
        mode: this.cashierMode,
      }));
      this.cashierSeatIds.set([]);
      this.cashierGuestName = '';
      this.cashierGuestEmail = '';
      await this.loadCashier();
      this.notify(this.cashierMode === 'sell' ? 'A jegyeladás elkészült.' : 'A pénztári foglalás elkészült.', 'success');
    } catch (error) {
      this.notify(errorMessage(error, 'A pénztári művelet nem sikerült.'), 'error');
    }
  }

  async issueReservation(id: string): Promise<void> {
    try {
      this.cashierReceipt.set(await this.api.issueTicket(id));
      await this.loadCashier();
      this.notify('A jegyek kiadása sikerült.', 'success');
    } catch (error) {
      this.notify(errorMessage(error, 'A foglaláshoz nem sikerült jegyet kiadni.'), 'error');
    }
  }

  async refreshPublicData(): Promise<void> {
    const [meta, shows] = await Promise.all([this.api.getMeta(), this.api.getShows()]);
    this.meta.set(meta);
    this.shows.set(shows);
  }

  currency(value: number): string {
    return `${new Intl.NumberFormat('hu-HU').format(value)} Ft`;
  }

  venueName(venueId: number): string {
    return this.meta()?.venues.find(venue => venue.id === venueId)?.name ?? 'Ismeretlen helyszín';
  }

  date(value: string): string {
    return new Intl.DateTimeFormat('hu-HU', {
      weekday: 'short',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(value));
  }

  statusLabel(status: string): string {
    const labels: Record<string, string> = {
      free: 'Szabad',
      reserved: 'Foglalt',
      payment_pending: 'Fizetésre vár',
      sold: 'Eladva',
      blocked: 'Letiltva',
      paid: 'Kifizetve',
      cancelled: 'Lemondva',
      expired: 'Lejárt',
    };
    return labels[status] ?? status;
  }

  reservationSeatLabels(seats: Reservation['seats']): string {
    return seats.map(seat => `${seat.row}${seat.number}`).join(', ');
  }

  hasTicketCodes(seats: Reservation['seats']): boolean {
    return seats.some(seat => Boolean(seat.ticketCode));
  }

  ticketCount(seatLabels: string): number {
    return seatLabels ? seatLabels.split(', ').length : 0;
  }

  private defaultShowTime(): string {
    const starts = new Date(Date.now() + 24 * 60 * 60 * 1000);
    starts.setMinutes(0, 0, 0);
    starts.setHours(18);
    return `${starts.getFullYear()}-${String(starts.getMonth() + 1).padStart(2, '0')}-${String(starts.getDate()).padStart(2, '0')}T18:00`;
  }

  private toLocalInputValue(value: string): string {
    const date = new Date(value);
    const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
    return localDate.toISOString().slice(0, 16);
  }

  private notify(text: string, kind: 'success' | 'error'): void {
    this.alert.set({ text, kind });
    window.setTimeout(() => {
      if (this.alert()?.text === text) this.alert.set(null);
    }, 6500);
  }
}

function groupRows(seats: Seat[]): { row: string; seats: Seat[] }[] {
  const rows = new Map<string, Seat[]>();
  for (const seat of seats) {
    const row = rows.get(seat.row) ?? [];
    row.push(seat);
    rows.set(seat.row, row);
  }
  return [...rows.entries()].map(([row, rowSeats]) => ({ row, seats: rowSeats }));
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof HttpErrorResponse && typeof error.error?.error === 'string') return error.error.error;
  return fallback;
}
