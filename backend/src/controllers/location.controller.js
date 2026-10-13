'use strict';

const db = require('../config/database');
const locations = require('../models/location.model');
const AppError = require('../utils/AppError');
const { sendSuccess } = require('../utils/response');

// Reference data changes rarely: let apps and CDNs cache it for an hour.
const CACHE_HEADER = 'public, max-age=3600';

async function listCounties(req, res) {
  const rows = await locations.listCounties(db);
  res.set('Cache-Control', CACHE_HEADER);
  return sendSuccess(
    res,
    rows.map((c) => ({ id: c.id, name: c.name, slug: c.slug, headquarters: { lat: c.lat, lng: c.lng } })),
  );
}

async function listSubCounties(req, res) {
  const { countyId } = req.valid.params;
  if (!(await locations.countyExists(db, countyId))) throw new AppError('NOT_FOUND', 'County not found.');
  const rows = await locations.listSubCounties(db, countyId);
  res.set('Cache-Control', CACHE_HEADER);
  return sendSuccess(
    res,
    rows.map((s) => ({ id: s.id, countyId: s.county_id, name: s.name })),
  );
}

module.exports = { listCounties, listSubCounties };
