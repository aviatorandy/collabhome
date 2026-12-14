import Anthropic from '@anthropic-ai/sdk';
import { AMENITIES, sourceFromUrl } from './extract.js';

const AMENITY_NAMES = AMENITIES.map(([name]) => name);

// Unknown values come back as "" or 0 so every field is always present.
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['is_listing', 'title', 'address', 'unit', 'neighborhood', 'price', 'beds', 'baths', 'sqft', 'url', 'available', 'no_fee', 'amenities', 'description'],
  properties: {
    is_listing: { type: 'boolean', description: 'True if the image shows a rental or for-sale home listing.' },
    title: { type: 'string', description: 'Short name for the place, e.g. building name or street address. "" if unknown.' },
    address: { type: 'string', description: 'Street address with city/state if shown, without the unit. "" if unknown.' },
    unit: { type: 'string', description: 'Apartment/unit number, e.g. "4B". "" if unknown.' },
    neighborhood: { type: 'string', description: '"" if unknown.' },
    price: { type: 'number', description: 'Monthly rent (or sale price) in dollars. 0 if unknown.' },
    beds: { type: 'number', description: 'Bedrooms; studio = 0. -1 if unknown.' },
    baths: { type: 'number', description: '0 if unknown.' },
    sqft: { type: 'number', description: 'Square feet. 0 if unknown.' },
    url: { type: 'string', description: 'Listing URL if visible in the screenshot (e.g. browser address bar). "" if not.' },
    available: { type: 'string', description: 'Move-in / available date as written. "" if unknown.' },
    no_fee: { type: 'boolean', description: 'True only if the listing says no broker fee.' },
    amenities: { type: 'array', items: { type: 'string', enum: AMENITY_NAMES }, description: 'Only amenities the image clearly states.' },
    description: { type: 'string', description: 'One or two sentences summarizing anything else notable. "" if nothing.' },
  },
};

const PROMPT = `This is a screenshot of a home listing (StreetEasy, Zillow, Apartments.com, a text message, etc.).
Read only what is visible and fill in the fields. Do not guess values that are not shown.`;

export function visionEnabled(env = process.env) {
  return Boolean(env.ANTHROPIC_API_KEY);
}

let client;

// Returns { fields, autofilled } like extractListing, or throws.
export async function readScreenshot(buffer, mime) {
  client ||= new Anthropic();
  const response = await client.beta.messages.create({
    model: 'claude-opus-5-5',
    max_tokens: 4000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: mime, data: buffer.toString('base64') } },
        { type: 'text', text: PROMPT },
      ],
    }],
  });
  if (response.stop_reason === 'refusal') throw new Error('The image could not be read.');
  const text = response.content.find((b) => b.type === 'text')?.text;
  if (!text) throw new Error('No details came back from the image.');
  return cleanVision(JSON.parse(text));
}

export function cleanVision(raw) {
  const fields = {};
  const str = (k) => { const v = String(raw[k] ?? '').trim(); if (v) fields[k] = v.slice(0, k === 'description' ? 2000 : 200); };
  ['title', 'address', 'unit', 'neighborhood', 'available', 'description'].forEach(str);
  const num = (k, min, max) => { const v = Number(raw[k]); if (Number.isFinite(v) && v >= min && v <= max) fields[k] = v; };
  num('price', 1, 100_000_000);
  num('beds', 0, 20);
  num('baths', 0.5, 20);
  num('sqft', 50, 50_000);
  if (/^https?:\/\//i.test(raw.url || '')) { fields.url = raw.url.trim(); fields.source = sourceFromUrl(fields.url); }
  if (raw.no_fee === true) fields.no_fee = true;
  const amenities = (Array.isArray(raw.amenities) ? raw.amenities : []).filter((a) => AMENITY_NAMES.includes(a));
  if (amenities.length) fields.amenities = [...new Set(amenities)];
  if (!fields.title && fields.address) fields.title = fields.address.split(',')[0];
  return { fields, autofilled: Object.keys(fields), isListing: raw.is_listing !== false };
}
