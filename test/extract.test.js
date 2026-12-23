import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractListing, htmlToParts, fromText, printedPage, transitFrom } from '../server/extract.js';

const streeteasyLike = `<!doctype html><html><head>
<title>123 Bedford Avenue #4B in Williamsburg, Brooklyn | StreetEasy</title>
<meta property="og:title" content="123 Bedford Avenue #4B in Williamsburg, Brooklyn | StreetEasy">
<meta property="og:image" content="https://photos.example.com/abc.jpg">
<meta name="description" content="Rental unit for $3,850 at 123 Bedford Avenue #4B. 2 beds, 1 bath, 850 ft². No fee.">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Apartment","name":"123 Bedford Avenue #4B",
 "address":{"@type":"PostalAddress","streetAddress":"123 Bedford Avenue #4B","addressLocality":"Brooklyn","addressRegion":"NY","postalCode":"11211"},
 "numberOfBedrooms":2,"numberOfBathroomsTotal":1,"floorSize":{"@type":"QuantitativeValue","value":850}}</script>
</head><body><main><h1>123 Bedford Avenue #4B</h1><p>Available Jan 15. Dishwasher, Elevator, Laundry in building. Pets allowed.</p></main></body></html>`;

test('StreetEasy-style page: structured data + title conventions', () => {
  const { fields, autofilled } = extractListing(htmlToParts(streeteasyLike, 'https://streeteasy.com/building/123-bedford-avenue-brooklyn/4b'));
  assert.equal(fields.title, '123 Bedford Avenue #4B');
  assert.equal(fields.address, '123 Bedford Avenue #4B, Brooklyn, NY 11211');
  assert.equal(fields.neighborhood, 'Williamsburg, Brooklyn');
  assert.equal(fields.unit, '4B');
  assert.equal(fields.price, 3850);
  assert.equal(fields.beds, 2);
  assert.equal(fields.baths, 1);
  assert.equal(fields.sqft, 850);
  assert.equal(fields.no_fee, true);
  assert.equal(fields.available, 'Jan 15');
  assert.equal(fields.source, 'StreetEasy');
  assert.equal(fields.image, 'https://photos.example.com/abc.jpg');
  assert.ok(fields.amenities.includes('Dishwasher'));
  assert.ok(fields.amenities.includes('Pets allowed'));
  assert.ok(!fields.amenities.includes('No pets'));
  assert.ok(autofilled.includes('price') && !autofilled.includes('source'));
});

test('Apartments.com-style @graph with offers', () => {
  const html = `<title>The Larkin - 50 Main St, Jersey City, NJ | Apartments.com</title>
  <script type="application/ld+json">{"@graph":[{"@type":"ApartmentComplex","name":"The Larkin",
   "address":{"streetAddress":"50 Main St","addressLocality":"Jersey City","addressRegion":"NJ"},
   "offers":{"@type":"AggregateOffer","lowPrice":"2,950"}}]}</script>`;
  const { fields } = extractListing(htmlToParts(html, 'https://www.apartments.com/the-larkin/abc/'));
  assert.equal(fields.title, 'The Larkin');
  assert.equal(fields.address, '50 Main St, Jersey City, NJ');
  assert.equal(fields.price, 2950);
  assert.equal(fields.source, 'Apartments.com');
});

test('pasted plain text', () => {
  assert.equal(fromText('2 beds 850 ft² no fee').sqft, 850);
  const f = fromText('Studio apartment\n$2,400/mo\n1 bath\n450 sq ft\nBroker fee: 15%');
  assert.equal(f.price, 2400);
  assert.equal(f.beds, 0);
  assert.equal(f.baths, 1);
  assert.equal(f.sqft, 450);
  assert.equal(f.no_fee, false);
});

test('pet policy: explicit no wins, cats-only means no dogs', async () => {
  const { extractListing: x } = await import('../server/extract.js');
  assert.deepEqual(x({ text: 'Cats only. Laundry in building.' }).fields.amenities.sort(), ['Cats allowed', 'Laundry in building', 'No dogs']);
  assert.deepEqual(x({ text: 'Pet friendly building. Sorry, no pets in this unit.' }).fields.amenities, ['No pets']);
  assert.ok(x({ text: 'Dogs allowed under 50 lbs' }).fields.amenities.includes('Dogs allowed'));
});

test('garbage input yields nothing rather than wrong facts', () => {
  const { fields, autofilled } = extractListing({ text: 'hello world $5' });
  assert.deepEqual(autofilled, []);
  assert.equal(fields.price, undefined);
});

test('address from pasted text and from listing URLs', async () => {
  const { addressFromText, addressFromUrl, extractListing: x } = await import('../server/extract.js');
  assert.equal(addressFromText('Nice spot\n240 E 55th St, Brooklyn, NY 11203\n$2,650'), '240 E 55th St, Brooklyn, NY 11203');
  assert.equal(addressFromText('Located at 88 Lorimer Street #3R, great light'), '88 Lorimer Street');
  assert.equal(addressFromUrl('https://www.apartments.com/240-e-55th-st-brooklyn-ny/zdc1nyz/'), '240 E 55th St, Brooklyn, NY');
  assert.equal(addressFromUrl('https://www.zillow.com/homedetails/123-Main-St-Brooklyn-NY-11211/12345_zpid/'), '123 Main St, Brooklyn, NY');
  assert.equal(addressFromUrl('https://streeteasy.com/rental/4567890'), null);
  const { fields } = x({ url: 'https://www.apartments.com/240-e-55th-st-brooklyn-ny/zdc1nyz/', text: '$2,650/mo 2 beds' });
  assert.equal(fields.title, '240 E 55th St');
  assert.equal(fields.address, '240 E 55th St, Brooklyn, NY');
});

test('a listing that says no units are available is marked unavailable', () => {
  assert.equal(extractListing({ meta: { description: 'Not available' } }).fields.stage, 'unavailable');
  assert.equal(extractListing({ text: 'Sorry, there are no units available at this time.' }).fields.stage, 'unavailable');
  assert.equal(extractListing({ meta: { description: '1 bd in Crown Heights. Parking not available.' } }).fields.stage, undefined);
  // A live StreetEasy page lists the unit's past rentals as "Off market" / "No longer available".
  const live = 'Rental Unit in Williamsburg\n657 Meeker Avenue #4B\n$2,550\nAvailable Now\nRental history\n04/12/2024 Listed by Corcoran $2,400\n06/01/2024 No longer available\n05/02/2023 Off market\nSimilar rentals\nNo longer available';
  assert.equal(extractListing({ url: 'https://streeteasy.com/building/657-meeker-avenue-brooklyn/4b', text: live }).fields.stage, undefined);
  assert.equal(extractListing({ text: 'Studio in Bushwick\nThis listing is no longer available.' }).fields.stage, 'unavailable');
});

test('utilities included are picked up from listing text', () => {
  const a = extractListing({ text: 'Heat and hot water included. Free WiFi.' }).fields.amenities;
  assert.ok(a.includes('Heat & hot water included'));
  assert.ok(a.includes('Internet included'));
});

test('lease, application fee, income rule and guarantor policy are read from text', () => {
  const f = extractListing({ text: '12-month lease. Application fee: $20. Applicants must earn 40x the rent. Guarantors accepted.' }).fields;
  assert.equal(f.lease_months, 12);
  assert.equal(f.app_fee, 20);
  assert.equal(f.income_x, 40);
  assert.ok(f.amenities.includes('Guarantor accepted'));
  assert.equal(extractListing({ text: 'Month-to-month available. No guarantors.' }).fields.lease_months, 0);
});

test('reads a listing saved with Print > Save as PDF', () => {
  const se = `Under NYC law, you can't be charged
a broker fee if you didn't hire a broker. Learn more
• $2,900 2
12/13/26, 11:38 PM 280 Meeker Avenue #608S in Williamsburg, Brooklyn | StreetEasy
https://streeteasy.com/building/the-vertex/608s?from_map=1&utm_source=web&lstt=GhZI… 1/9
$2,900 for rent
- ft² 2 rooms Studio 1 bath
Available
1/1/2027
Inquire about the possibility of In-Unit Laundry!
Parking available($300 monthly)
First & Security - NO BROKER FEE.
Guarantors accepted Pets allowed`;
  const p = printedPage(se);
  assert.equal(p.url, 'https://streeteasy.com/building/the-vertex/608s');
  const { fields } = extractListing({ url: p.url, title: p.title, text: p.text });
  assert.equal(fields.price, 2900);
  assert.equal(fields.unit, '608S');
  assert.equal(fields.neighborhood, 'Williamsburg, Brooklyn');
  assert.equal(fields.no_fee, true);
  assert.equal(fields.available, '1/1/2027');
  assert.equal(fields.source, 'StreetEasy');
  assert.ok(!fields.amenities.includes('In-unit laundry'));
  assert.ok(fields.amenities.includes('Guarantor accepted'));

  const ac = `Bedrooms
1
Bathrooms
1
Square Feet
675 sq ft
Welcome to Madison Street #3B, a beautifully designed one-bedroom
$1,800 / month
New York / Kings County /
Brooklyn / Bushwick 
12/13/26, 11:38 PM 1094 Madison St Unit 1094 Madison Street, Brooklyn, NY 11221 - Room for Rent in Brooklyn, NY | Apartments.com
https://www.apartments.com/1094-madison-st-brooklyn-ny-unit-1094-madison-street/5jk0ycp/ 1/6
Hattie Carthan Garden
Utilities Included
Gas, Water, Electricity Included`;
  const q = printedPage(ac);
  const g = extractListing({ url: q.url, title: q.title, text: q.text }).fields;
  assert.equal(g.title, '1094 Madison St');
  assert.equal(g.address, '1094 Madison St, Brooklyn, NY 11221');
  assert.equal(g.unit, '3B');
  assert.equal(g.neighborhood, 'Bushwick, Brooklyn');
  assert.equal(g.price, 1800);
  assert.equal(g.beds, 1);
  assert.equal(g.baths, 1);
  assert.deepEqual(g.amenities.sort(), ['Electric included', 'Gas included']);
});

test('uses the 1-year rent when the advertised price is a short-stay rate', () => {
  const text = `$2,900 / month
The advertised rate of $2,900/month is the lowest available price, based on a 3 month(s) and 1 day(s) stay with a move-in date of December 14, 2026. If you’re looking for a 1-year stay, the rate is $4,810/month.`;
  const { fields } = extractListing({ text });
  assert.equal(fields.price, 4810);
  assert.match(fields.description, /short-stay rate/);
});

test('nearest subway from the listing transit section', () => {
  const apts = 'Transportation\nTransit / Subway\tDistance\nMorgan Avenue (L)\t4 min walk\t0.2 mi\nJefferson Street (L)\t9 min walk\t0.5 mi\nCommuter Rail\nAtlantic Terminal\t12 min drive\t3.1 mi';
  assert.deepEqual(transitFrom(apts), { transit: 'L · Morgan Avenue', transit_min: 4 });
  assert.deepEqual(transitFrom('Nearby transit\nJ M\nFlushing Av\n0.61 miles\nL\nMorgan Av\n0.22 miles'), { transit: 'L · Morgan Av', transit_min: 4 });
  assert.deepEqual(transitFrom('Transit\nDelancey St-Essex St M J Z F 0.15 miles'), { transit: 'M J Z F · Delancey St-Essex St', transit_min: 3 });
  assert.deepEqual(transitFrom('Transit\nG L at Lorimer St 0.18 miles\nL at Graham Av 0.27 miles'), { transit: 'G L · Lorimer St', transit_min: 4 });
  assert.deepEqual(transitFrom('Steps from the park, 5 min walk to cafes.'), {});
  const { fields } = extractListing({ url: 'https://www.apartments.com/x/', title: '206 Scholes St', text: '$3,450/mo 1 bed\n' + apts });
  assert.equal(fields.transit, 'L · Morgan Avenue');
  assert.equal(fields.transit_min, 4);
});

test('RentHop: street-only address, photo counter, bus stops are not subway', () => {
  const text = `New York › Manhattan › Roosevelt Island › Main Street
1 of 20

Main Street
Roosevelt Island, Manhattan, 10044
$2,705 No Fee
Studio 1 Bath 525 Sqft

PUBLIC TRANSIT
Red Bus Octagon Express
888 Main Street (The Octagon) (Under 500 ft - 3 min walk)
Roosevelt Island Operating Corporation
Red Bus
2/6
12/14/26, 2:55 PM
Studio at Main Street for $2,705 by Asen Grigorov | RentHop
40 River Road East (0.26 mi - 6 min walk)
Roosevelt Island Operating Corporation`;
  const { fields } = extractListing({ url: 'https://www.renthop.com/listings/main-street/506/61826678', title: 'Studio at Main Street for $2,705 by Asen Grigorov, LIC Rental Expert | RentHop', text });
  assert.equal(fields.title, 'Main Street');
  assert.equal(fields.address, 'Main Street, Roosevelt Island, Manhattan, 10044');
  assert.equal(fields.neighborhood, 'Roosevelt Island, Manhattan');
  assert.equal(fields.price, 2705);
  assert.equal(fields.beds, 0);
  assert.equal(fields.sqft, 525);
  assert.equal(fields.transit, undefined);
});

test('Zillow PDF: ignore the sidebar of other buildings', () => {
  const text = `Brooklyn NY Rental Listings
$3,576+ Total monthly price
Eagle and West | 1 Eagle St, Brooklyn, NY
$3,576 Studio $4,596 1bd $8,071 2bd
Swimming pool • Rare in New York 19%
$5,155+ Total monthly price
Apartment for rent
$2,300/mo Fees may apply
109 Grove St, # 2, Brooklyn, NY 11221
1
beds
1
baths
--
sqft
Apartment Available now Cats, dogs OK
Air conditioner, central
12/14/26, 3:04 PM 109 Grove St #2, Brooklyn, NY 11221 | Zillow
https://www.zillow.com/homedetails/109-Grove-St-2-Brooklyn-NY-11221/466828061_zpid/ 1/1`;
  const { fields } = extractListing({ url: 'https://www.zillow.com/homedetails/109-Grove-St-2-Brooklyn-NY-11221/466828061_zpid/', title: '109 Grove St #2, Brooklyn, NY 11221 | Zillow', text });
  assert.equal(fields.address, '109 Grove St, Brooklyn, NY 11221');
  assert.equal(fields.unit, '2');
  assert.equal(fields.price, 2300);
  assert.equal(fields.beds, 1);
  assert.equal(fields.baths, 1);
  assert.equal(fields.sqft, undefined);
  assert.deepEqual(fields.amenities.sort(), ['Cats allowed', 'Central A/C', 'Dogs allowed']);
});

test('max people: read when stated, otherwise N/A (not marked as autofilled)', () => {
  const none = extractListing({ text: '123 Bedford Ave, Brooklyn, NY\n$3,000/mo 1 bed' });
  assert.equal(none.fields.max_occupants, 99);
  assert.ok(!none.autofilled.includes('max_occupants'));
  const said = extractListing({ text: '123 Bedford Ave, Brooklyn, NY\n$3,000/mo 1 bed. Maximum 2 occupants.' });
  assert.equal(said.fields.max_occupants, 2);
  assert.ok(said.autofilled.includes('max_occupants'));
});

test('Housing Connect lottery: building, lowest rent, unit table (PDF and live-page text)', () => {
  const pdf = `12/15/26, 11:12 AM Lottery Details -Housing Connect
NYC
Housing Connect https://nyc.gov/housingconnect
Greenpoint Complex
200 McGuinnes Boulevard, Brooklyn
240 Greenpoint Avenue, Brooklyn
No application fee • No broker's fee • Smoke-free
Application deadline
March 10, 2019
Nearby Transit Options:
2 3 4 L
Amenities
Doorman Building • Onsite Laundry Services • Pet Friendly • Fitness Center
 Available Units and Income Requirements
Studios
Household Size Household Income Monthly rent Units Available
1 $15,429.00 - $21,930.00 395 4
1 $32,606.00 - $43,860.00 896 20
1 Bedroom
Household Size Household Income Monthly rent Units Available
1
2
$16,560.00 - $21,930.00
$16,560.00 - $25,050.00
426 10
3. Tenant pays electricity.
https://housingconnect.nyc.gov/PublicWeb/details/7767 1/1`;
  const p = printedPage(pdf);
  const { fields: f } = extractListing({ url: p.url, title: p.title, text: p.text });
  assert.equal(f.source, 'Housing Connect');
  assert.equal(f.url, 'https://housingconnect.nyc.gov/PublicWeb/details/7767');
  assert.equal(f.title, 'Greenpoint Complex');
  assert.equal(f.address, '200 McGuinnes Boulevard, Brooklyn');
  assert.equal(f.price, 395);
  assert.equal(f.beds, undefined);
  assert.equal(f.app_fee, 0);
  assert.equal(f.no_fee, true);
  assert.equal(f.transit, '2 3 4 L');
  assert.match(f.description, /Apply by March 10, 2019/);
  assert.match(f.description, /1 BR: \$426\/mo · household of 1–2 · 10 units/);
  // Bookmarklet capture of the live page: table cells come tab-separated.
  const live = 'Greenpoint Complex\n200 McGuinnes Boulevard, Brooklyn\nAvailable Units and Income Requirements\nStudios\nHousing Size\tIncome\n1\t$15,429.00 - $21,930.00\t$395\t4';
  const g = extractListing({ url: 'https://housingconnect.nyc.gov/PublicWeb/details/1', title: 'Lottery Details -Housing Connect', text: live }).fields;
  assert.equal(g.price, 395);
  assert.equal(g.beds, 0);
});
