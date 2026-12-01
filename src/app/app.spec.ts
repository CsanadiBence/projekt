import { TestBed } from '@angular/core/testing';
import { ApiService } from './api.service';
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
});
