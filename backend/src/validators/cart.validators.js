'use strict';

const { z } = require('zod');
const f = require('./common.validators');

const quantity = z.number().int().min(1).max(999);

module.exports = {
  view: z.object({ addressId: f.uuid.optional() }),
  addItem: z.strictObject({ productId: f.uuid, quantity: quantity.default(1), addressId: f.uuid.optional() }),
  updateItem: z.strictObject({ quantity, addressId: f.uuid.optional() }),
  itemParams: z.object({ id: f.uuid }),
  validate: z.strictObject({ addressId: f.uuid }),
};
