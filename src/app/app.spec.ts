import { TestBed } from '@angular/core/testing';
import { ApiService, Seat, Show } from './api.service';
import { App } from './app';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [{
        provide: ApiService,
        useValue: {
          token: null,
          getMeta: async () => ({ venues: [], rooms: [], films: [], paymentEnabled: false }),
          getShows: async () => [],
        },
      }],
    }).compileComponents();
  });

  it('renders the Vigadó brand and public programme', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.brand-copy strong')?.textContent).toContain('VIGADÓ');
    expect(compiled.querySelector('h1')?.textContent).toContain('Találkozzunk');
  });

  it('filters upcoming shows by venue and search text', () => {
    const app = TestBed.createComponent(App).componentInstance;
    app.shows.set([
      { ...makeShow(1, 'Az utolsó nyár', 1), genre: 'Dráma' },
      { ...makeShow(2, 'Űrjárat', 2), genre: 'Kaland' },
    ]);

    app.selectedVenue.set('2');
    expect(app.filteredShows().map(show => show.title)).toEqual(['Űrjárat']);

    app.selectedVenue.set('all');
    app.searchText.set('nyár');
    expect(app.filteredShows().map(show => show.title)).toEqual(['Az utolsó nyár']);
  });

  it('totals the selected seat prices and labels seat states', () => {
    const app = TestBed.createComponent(App).componentInstance;
    const seats: Seat[] = [
      { id: '1-A-1', row: 'A', number: 1, sector: 'Erkély', price: 2500, customPrice: null, status: 'free' },
      { id: '1-A-2', row: 'A', number: 2, sector: 'Erkély', price: 3000, customPrice: 3000, status: 'free' },
    ];
    app.seats.set(seats);
    app.selectedSeatIds.set(seats.map(seat => seat.id));

    expect(app.selectedTotal()).toBe(5500);
    expect(app.selectedSeatLabels()).toBe('A1, A2');
    expect(app.statusLabel('blocked')).toBe('Letiltva');
  });
});

function makeShow(id: number, title: string, venueId: number): Show {
  return {
    id,
    title,
    genre: 'Dráma',
    durationMinutes: 100,
    startsAt: '2026-12-03T18:00:00.000Z',
    basePrice: 2500,
    filmId: id,
    description: 'Mintaelőadás',
    posterUrl: '',
    roomId: id,
    roomName: 'Nagyterem',
    venueId,
    venueName: `Vigadó ${venueId}`,
    venueAddress: 'Kisújszállás',
  };
}
