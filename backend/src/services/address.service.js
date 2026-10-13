'use strict';

/**
 * Customers' saved delivery addresses. The 50 km shopping radius is measured
 * from these (docs/00-specification-analysis.md, C2).
 */

const db = require('../config/database');
const addresses = require('../models/address.model');
const locations = require('../models/location.model');
const locationService = require('./location.service');
const AppError = require('../utils/AppError');

const MAX_ADDRESSES = 20;

function toApi(a) {
  return {
    id: a.id,
    label: a.label,
    location: { lat: a.lat, lng: a.lng },
    county: { id: a.county_id, name: a.county_name },
    subCounty: a.sub_county_id ? { id: a.sub_county_id, name: a.sub_county_name } : null,
    addressLine: a.address_line,
    landmark: a.landmark,
    deliveryInstructions: a.delivery_instructions,
    isDefault: a.is_default,
    createdAt: a.created_at,
    updatedAt: a.updated_at,
  };
}

/**
 * Decides the county for a pin. With boundary polygons the map decides (a
 * mismatching county from the app is rejected). Without them the customer's
 * choice is used, because nearest-headquarters is only an estimate.
 */
async function placeAddress(q, input) {
  const resolved = await locationService.assertInServiceArea(input.lat, input.lng, q);

  let countyId = input.countyId ?? resolved.county.id;
  let subCountyId = input.subCountyId ?? null;
  if (!resolved.approximate) {
    if (input.countyId && input.countyId !== resolved.county.id) {
      throw new AppError('INVALID_LOCATION', `This pin is in ${resolved.county.name} County, not the county selected.`);
    }
    countyId = resolved.county.id;
    subCountyId = input.subCountyId ?? (resolved.subCounty ? resolved.subCounty.id : null);
  }

  if (!(await locations.countyExists(q, countyId))) throw new AppError('INVALID_LOCATION');
  if (subCountyId !== null && !(await locations.subCountyInCounty(q, subCountyId, countyId))) {
    throw new AppError('INVALID_LOCATION', 'The selected sub-county is not in the selected county.');
  }
  return { ...input, countyId, subCountyId };
}

async function list(customerId) {
  return (await addresses.listForCustomer(db, customerId)).map(toApi);
}

async function get(customerId, addressId) {
  const a = await addresses.findOwned(db, customerId, addressId);
  if (!a) throw new AppError('NOT_FOUND', 'Address not found.');
  return toApi(a);
}

async function create(customerId, input) {
  const id = await db.withTransaction(async (c) => {
    if ((await addresses.countForCustomer(c, customerId)) >= MAX_ADDRESSES) {
      throw new AppError('ADDRESS_LIMIT_REACHED', `You can save up to ${MAX_ADDRESSES} addresses.`);
    }
    const placed = await placeAddress(c, input);
    const newId = await addresses.insert(c, customerId, placed);
    const isFirst = (await addresses.countForCustomer(c, customerId)) === 1;
    if (input.isDefault || isFirst) await addresses.setDefault(c, customerId, newId);
    return newId;
  });
  return get(customerId, id);
}

async function update(customerId, addressId, patch) {
  await db.withTransaction(async (c) => {
    const current = await addresses.findOwned(c, customerId, addressId, { forUpdate: true });
    if (!current) throw new AppError('NOT_FOUND', 'Address not found.');

    const moved = patch.lat !== undefined || patch.countyId !== undefined || patch.subCountyId !== undefined;
    const merged = {
      label: patch.label ?? current.label,
      lat: patch.lat ?? current.lat,
      lng: patch.lng ?? current.lng,
      countyId: patch.countyId ?? (moved ? undefined : current.county_id),
      subCountyId: patch.subCountyId !== undefined ? patch.subCountyId : moved ? undefined : current.sub_county_id,
      addressLine: patch.addressLine ?? current.address_line,
      landmark: patch.landmark !== undefined ? patch.landmark : current.landmark,
      deliveryInstructions:
        patch.deliveryInstructions !== undefined ? patch.deliveryInstructions : current.delivery_instructions,
    };
    const placed = await placeAddress(c, merged);
    await addresses.update(c, customerId, addressId, placed);
    if (patch.isDefault === true) await addresses.setDefault(c, customerId, addressId);
  });
  return get(customerId, addressId);
}

async function remove(customerId, addressId) {
  await db.withTransaction(async (c) => {
    const current = await addresses.findOwned(c, customerId, addressId, { forUpdate: true });
    if (!current) throw new AppError('NOT_FOUND', 'Address not found.');
    await addresses.remove(c, customerId, addressId);
    if (current.is_default) await addresses.setDefault(c, customerId, await addresses.mostRecentId(c, customerId));
  });
}

/** The point to measure the 50 km radius from, for an address the customer owns. */
async function originFor(customerId, addressId, q = db) {
  const a = await addresses.findOwned(q, customerId, addressId);
  if (!a) throw new AppError('NOT_FOUND', 'Address not found.');
  return { lat: a.lat, lng: a.lng, countyId: a.county_id, addressId: a.id };
}

/**
 * Where a customer is shopping from: a saved address (preferred - the radius is
 * measured from the delivery address) or the phone's GPS position, which must be in Kenya.
 */
async function resolveOrigin(customerId, { addressId, lat, lng }) {
  if (addressId) return originFor(customerId, addressId);
  const place = await locationService.assertInServiceArea(lat, lng);
  return { lat, lng, countyId: place.county ? place.county.id : null, addressId: null };
}

module.exports = { list, get, create, update, remove, originFor, resolveOrigin, MAX_ADDRESSES };
