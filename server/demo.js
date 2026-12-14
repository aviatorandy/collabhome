// "See an example board": every visitor gets a fresh copy they can poke at freely.
const day = (n) => new Date(Date.now() + n * 86400e3);
const ymd = (d) => d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();

const PLACES = [
  { title: '418 Bergen St #3R', neighborhood: 'Park Slope, Brooklyn', price: 3150, beds: 1, baths: 1, sqft: 720, no_fee: true, available: 'Now', max_occupants: 0, amenities: ['Dishwasher', 'In-unit laundry', 'Dogs allowed', 'Cats allowed', 'Heat & hot water included'], stage: 'tour_scheduled', tour: 2, votes: { Sam: 1, Jordan: 1 }, comment: ['Jordan', 'Laundry in the unit!! This is the one.'] },
  { title: '77 Clinton Ave #5C', max_occupants: 2, neighborhood: 'Clinton Hill, Brooklyn', price: 2890, beds: 1, baths: 1, sqft: 650, no_fee: false, available: 'Feb 1', amenities: ['Elevator', 'Dishwasher', 'Cats allowed', 'No dogs', 'Outdoor space'], stage: 'toured', votes: { Sam: 1, Jordan: 0 }, review: ['Sam', 5, 'Huge windows, quiet street. Bedroom fits a queen.'] },
  { title: '1203 Bedford Ave #2', max_occupants: 2, neighborhood: 'Bed-Stuy, Brooklyn', price: 2600, beds: 1, baths: 1, sqft: 600, no_fee: true, available: 'Now', amenities: ['Walk-up', 'Dogs allowed', 'Cats allowed', 'Dishwasher'], stage: 'tour_requested', votes: { Jordan: 1 } },
  { title: '55 Wythe Ave #9F', max_occupants: 2, neighborhood: 'Williamsburg, Brooklyn', price: 3600, beds: 1, baths: 1, sqft: 800, no_fee: true, available: 'Jan 15', amenities: ['Doorman', 'Elevator', 'Gym', 'In-unit laundry', 'Dishwasher', 'Dogs allowed'], stage: 'applied', votes: { Sam: 1, Jordan: 1 }, comment: ['Sam', 'Over budget but the roof deck... sent the application.'] },
  { title: '290 Eastern Pkwy #4A', max_occupants: 2, neighborhood: 'Crown Heights, Brooklyn', price: 2450, beds: 1, baths: 1, sqft: 580, no_fee: false, available: 'Now', amenities: ['No dogs', 'Cats allowed', 'Heat & hot water included'], stage: 'interested', votes: { Sam: 0 } },
  { title: '16 Lefferts Pl #1', max_occupants: 2, neighborhood: 'Clinton Hill, Brooklyn', price: 2750, beds: 0, baths: 1, sqft: 450, available: 'Now', amenities: ['Walk-up', 'No dogs'], stage: 'passed', out_reason: 'Studio, and the kitchen is a hallway.', votes: { Sam: -1, Jordan: -1 } },
];

export async function createDemoBoard(store, base, visitor) {
  const board = await store.createBoard('Example · Brooklyn 1BR');
  await store.updateBoard(board.id, { criteria: {
    price: { weight: 3, must: true, value: 3800 }, beds: { weight: 1, must: true, value: 1 },
    laundry: { weight: 2 }, dishwasher: { weight: 1 }, no_fee: { weight: 2 },
    people: { weight: 0, must: true, value: 2 }, movein: { weight: 0, must: true, value: ymd(day(45)) },
  } });
  for (const m of ['Sam', 'Jordan', visitor].filter(Boolean)) await store.joinBoard(board.id, m);
  let i = 0;
  for (const p of PLACES) {
    i += 1;
    const { votes, comment, review, tour, ...fields } = p;
    const l = await store.createListing(board.id, { ...fields, image: `${base}/demo/${i}.svg`, tour_at: tour ? day(tour).toISOString() : null }, { addedBy: i % 2 ? 'Sam' : 'Jordan' });
    for (const [u, v] of Object.entries(votes || {})) await store.setVote(l.id, u, v);
    if (comment) await store.addComment(l.id, comment[0], comment[1]);
    if (review) await store.setReview(l.id, review[0], review[1], review[2]);
  }
  return board;
}
