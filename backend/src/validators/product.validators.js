'use strict';

const { z } = require('zod');
const f = require('./common.validators');

const lat = z.coerce.number().min(-90).max(90);
const lng = z.coerce.number().min(-180).max(180);
const page = z.coerce.number().int().min(1).max(500).default(1);
const limit = z.coerce.number().int().min(1).max(50).default(20);
const id = z.coerce.number().int().positive();

const name = z.string().trim().min(2, 'Product name is too short').max(120);
const description = z.string().trim().max(5000).nullable();
// Prices are integers in cents: KES 180 = 18000. Maximum KES 10,000,000.
const priceCents = z
  .number()
  .int('Price must be in whole cents')
  .min(100, 'Minimum price is KES 1')
  .max(1_000_000_000)
  // M-Pesa only moves whole shillings, so prices are whole shillings (cents = multiple of 100).
  .refine((v) => v % 100 === 0, 'Prices must be whole shillings (e.g. 4500 for KES 45)');
const stockQuantity = z.number().int().min(0).max(1_000_000);
const sku = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9._-]{1,64}$/, 'SKU may contain letters, numbers, . _ and -')
  .nullable();

const lowStockThreshold = z.number().int().min(0).max(100_000);

const createProduct = z.strictObject({
  name,
  description: description.optional(),
  categoryId: id,
  subcategoryId: id,
  priceCents,
  stockQuantity,
  sku: sku.optional(),
  lowStockThreshold: lowStockThreshold.optional(),
});

/** The full list of options (UPDATE-6). An empty list turns options off (price and stock set on the product again). */
const setOptions = z
  .strictObject({
    optionName: z.string().trim().min(1).max(30).nullable(),
    options: z
      .array(
        z.strictObject({
          id: f.uuid.optional(), // an existing option; without it, a new one
          label: z.string().trim().min(1, 'Name each option').max(60),
          priceCents,
          stockQuantity,
          sku: sku.optional(),
        }),
      )
      .max(50, 'At most 50 options'),
    // When options are turned off, the product needs its own price and stock again.
    priceCents: priceCents.optional(),
    stockQuantity: stockQuantity.optional(),
  })
  .refine((b) => b.options.length !== 1, { message: 'Add at least two options, or none', path: ['options'] })
  .refine((b) => new Set(b.options.map((o) => o.label.toLowerCase())).size === b.options.length, {
    message: 'Each option needs a different name',
    path: ['options'],
  })
  .refine((b) => b.options.length > 0 || (b.priceCents !== undefined && b.stockQuantity !== undefined), {
    message: 'Without options, give the product a price and stock',
    path: ['priceCents'],
  });

const updateProduct = z
  .strictObject({
    name: name.optional(),
    description: description.optional(),
    categoryId: id.optional(),
    subcategoryId: id.optional(),
    priceCents: priceCents.optional(),
    stockQuantity: stockQuantity.optional(),
    sku: sku.optional(),
    status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
    lowStockThreshold: lowStockThreshold.optional(),
  })
  .refine((b) => Object.keys(b).length > 0, { message: 'Nothing to update' });

const vendorList = z.object({
  status: z.enum(['PENDING_APPROVAL', 'ACTIVE', 'INACTIVE', 'OUT_OF_STOCK', 'SUSPENDED']).optional(),
  q: z.string().trim().min(1).max(80).optional(),
  // Only products at or below their low-stock level.
  lowStock: z.enum(['true', 'false']).optional(),
  page,
  limit,
});

const productParams = z.object({ id: f.uuid });
const imageParams = z.object({ id: f.uuid, imageId: f.uuid });
const reorderImages = z.strictObject({ imageIds: z.array(f.uuid).min(1).max(20) });

const origin = {
  addressId: f.uuid.optional(),
  lat: lat.optional(),
  lng: lng.optional(),
};
const needsOrigin = (v) => v.addressId !== undefined || (v.lat !== undefined && v.lng !== undefined);
const originMessage = { message: 'Provide addressId, or lat and lng', path: ['addressId'] };

const search = z
  .object({
    ...origin,
    q: z.string().trim().min(1).max(80).optional(),
    categoryId: id.optional(),
    subcategoryId: id.optional(),
    sort: z.enum(['relevance', 'price_asc', 'price_desc', 'distance', 'newest', 'popular']).default('relevance'),
    page,
    limit,
  })
  .refine(needsOrigin, originMessage);

const originQuery = z.object(origin).refine(needsOrigin, originMessage);

// ---- Admin -------------------------------------------------------------------
const adminList = z.object({
  status: z.enum(['PENDING_APPROVAL', 'ACTIVE', 'INACTIVE', 'OUT_OF_STOCK', 'SUSPENDED']).optional(),
  q: z.string().trim().min(2).max(80).optional(),
  shopId: f.uuid.optional(),
  page,
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
const reason = z.string().trim().min(5, 'Give a reason (at least 5 characters)').max(500);
const approve = z.strictObject({ note: z.string().trim().max(500).optional() });
const withReason = z.strictObject({ reason });
const adminEdit = z
  .strictObject({
    name: name.optional(),
    description: description.optional(),
    categoryId: id.optional(),
    subcategoryId: id.optional(),
    reason,
  })
  .refine((b) => Object.keys(b).length > 1, { message: 'Nothing to update' });

module.exports = {
  createProduct,
  updateProduct,
  setOptions,
  vendorList,
  productParams,
  imageParams,
  reorderImages,
  search,
  originQuery,
  adminList,
  approve,
  withReason,
  adminEdit,
};
