import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractListing, htmlToParts, fromText } from '../server/extract.js';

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
