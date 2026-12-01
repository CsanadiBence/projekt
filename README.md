# Kisújszállási Vigadó — online jegyfoglaló

Teljes körű, magyar nyelvű bemutatóalkalmazás mozi- és előadásműsorhoz. Az Angular-ügyfél és a Node.js/Express API közösen egy tartós SQLite-adatbázisban kezeli a műsorokat, termeket, árakat, foglalásokat és jegyeladásokat.

## Előfeltételek

- Node.js 20.19 vagy újabb és npm.
- A fejlesztői felület a 4201-es, az API a 3001-es porton fut. Ezek a portok elkerülik a már futó Angular és API alkalmazásokkal való ütközést.

## Telepítés és indítás

A projekt gyökerében telepítsd a függőségeket:

```powershell
npm install
npm --prefix server install
```

Indítsd el az API-t az első terminálban:

```powershell
npm run start:api
```

Indítsd el az Angular-felületet egy második terminálból:

```powershell
npm start
```

Nyisd meg a `http://localhost:4201` címet. Az Angular fejlesztői proxy automatikusan a `3001`-es API-hoz irányítja az `/api` és `/uploads` kéréseket. Az API első indításkor automatikusan létrehozza a `server/data/vigado.sqlite` adatbázist, két helyszín, három terem, mintaszékek, filmek, előadások, valamint demó adminisztrátori és pénztárosi fiókok hozzáadásával. A foglalási és jegyeladási adatok újraindítás után is megmaradnak.

**Demó adminisztrátor:** `admin@vigado.local` / `vigado123`  
**Demó pénztáros:** `penztar@vigado.local` / `vigado123`

Ezek a nyilvános, helyi bemutatóhoz készült fiókok. Éles vagy nyilvánosan elérhető telepítésnél állítsd be a `SEED_DEMO_DATA=false` változót és a saját kezdeti fiókokat. Az indításkor ellenőrzött demóadat-feltöltés az adatbázis újraindítása esetén is megőrzi a már rögzített foglalásokat és eladásokat.

## Stripe tesztfizetés

Kártyás tesztfizetéshez készítsd el a `server/.env` fájlt a `server/.env.example` alapján. A `.env`, az adatbázis és a feltöltött plakátok nem kerülnek Gitbe.

1. Állítsd be a Stripe tesztmódú `STRIPE_SECRET_KEY` és a véletlenszerűen generált `JWT_SECRET` értékét.
2. Indítsd újra az API-t; a fizetési gomb akkor válik elérhetővé, ha a Stripe kulcs be van állítva.
3. A sikeresen kifizetett Stripe Checkout-munkamenetek webhook eseményekkel vagy a sikeres visszatérési oldal szerveroldali visszaellenőrzésével kerülnek jeggyé. Webhook teszteléséhez állítsd be a `STRIPE_WEBHOOK_SECRET` értékét, és a Stripe CLI-t irányítsd a `http://localhost:3001/api/payments/webhook` végpontra.
4. A megszakított vagy lejárt fizetések idejére foglalt helyek újra felszabadulnak. A bankkártyaadatokat a Vigadó API nem tárolja.

Valódi vagy tesztmódú fizetésekhez szükség van a Stripe saját fejlesztői fiókjára és titkos kulcsaira; kulcsot ne küldj üzenetben és ne commitolj.

## Fő funkciók

- Látogatói műsor helyszín- és szűrhető kereséssel, mozi- és élő programokkal.
- Interaktív ülőhelytérkép, külön szabad, foglalt, eladott és letiltott jelzésekkel.
- Online foglalás, névre és e-mail-címre szóló visszaigazolással és egyedi foglalási azonosítóval.
- Elkülönített, szerver által ellenőrzött adminisztrátori és pénztárosi jogosultság.
- Helyszínekhez rendelt termek és mintaszékek; új film, időpont, plakát és munkatársi fiók felvétele.
- Alapár, szektorár és egyedi székár az előírt elsőbbségi sorrendben.
- Helyszíni foglalás, jegyeladás és jegykiadás korábban rögzített pénztári foglaláshoz.
- Adminisztrációs foglalási lista és helyszín, előadás vagy dátum szerinti szűrhető jegyeladási összesítés.
- A székválasztás tranzakcióval és egyedi adatbázis-korlátokkal történő védelme az online és pénztári ütközésektől.

## Ellenőrzés

```powershell
npm run build
npm test
npm --prefix server test
```

## Arculat

Az alkalmazás saját, CSS-alapú, visszafogott Vigadó-emblémát használ átmenetek és mesterségesen generált plakátképek nélkül. A színpaletta mély zöld, törtfehér és visszafogott okker; a betűpár DM Sans és Playfair Display. A filmekhez dekoratív, semleges helyőrző-plakát jár, amelyet az adminisztrátor saját képre cserélhet. A foglalói felület keskeny képernyőn és billentyűzettel is használható.

## Fontos keretek

Ez egy helyben futtatható oktatási és demonstrációs MVP. Nyilvános, éles telepítés előtt konfigurálni kell a megbízható HTTPS-végpontokat, a környezetspecifikus biztonsági beállításokat, a mentést és a jelszó-visszaállítást. A Stripe-kártyás vásárlás csak valós tesztkulcsokkal és fizetési szolgáltatói visszaigazolással mutatható be.
