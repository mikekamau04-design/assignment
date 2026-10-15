'use strict';

const { Router } = require('express');
const healthRoutes = require('./health.routes');
const authRoutes = require('./auth.routes');
const locationRoutes = require('./location.routes');
const customerRoutes = require('./customer.routes');
const vendorRoutes = require('./vendor.routes');
const adminRoutes = require('./admin.routes');
const riderRoutes = require('./rider.routes');
const catalogRoutes = require('./catalog.routes');
const orderRoutes = require('./order.routes');
const deliveryRoutes = require('./delivery.routes');
const paymentRoutes = require('./payment.routes');
const ratingRoutes = require('./rating.routes');
const advertisementRoutes = require('./advertisement.routes');
const superAdminRoutes = require('./superAdmin.routes');
const notificationRoutes = require('./notification.routes');
const supportRoutes = require('./support.routes');
const config = require('../config');

/**
 * Mounts every route group under /api/v1.
 * Each phase adds its group here.
 */
const router = Router();

router.use('/health', healthRoutes);
router.use('/auth', authRoutes);
router.use('/locations', locationRoutes);
router.use('/customers/me/favourites', require('./favourites.routes').router);
router.use('/customers', customerRoutes.customers);
router.use('/vendors/me/promo-codes', require('./promo.routes').vendor);
router.use('/vendors', vendorRoutes.router); // /vendors/me... must come before /vendors/:slug
router.use('/vendors', ratingRoutes.vendorMe);
router.use('/vendors', catalogRoutes.vendorProducts);
router.use('/vendors', orderRoutes.vendor);
router.use('/vendors', ratingRoutes.shops);
router.use('/vendors', customerRoutes.vendors);
router.use('/riders', riderRoutes.router);
router.use('/riders', ratingRoutes.rider);
router.use('/categories', catalogRoutes.categories);
router.use('/products', ratingRoutes.products); // /products/:id/reviews
router.use('/products', catalogRoutes.products);
router.use('/cart', catalogRoutes.cart);
// Rider <-> customer chat and masked calls (UPDATE-11).
const contactRoutes = require('./contact.routes');
router.use('/orders', contactRoutes.customer);
router.use('/deliveries', contactRoutes.rider);
router.use('/voice', contactRoutes.voice);
router.use('/orders', deliveryRoutes.customer);
router.use('/orders', ratingRoutes.customer);
router.use('/orders', orderRoutes.customer);
router.use('/deliveries', deliveryRoutes.rider);
router.use('/payments', paymentRoutes.payments);
router.use('/wallets', paymentRoutes.wallets);
router.use('/users', customerRoutes.users);
router.use('/settings', customerRoutes.settings);
router.use('/advertisements', advertisementRoutes);
router.use('/notifications', notificationRoutes);
router.use('/support', supportRoutes.app);
router.use('/admin', adminRoutes);
router.use('/super-admin', superAdminRoutes);

// Development-only helpers (e.g. simulating a payment before M-Pesa is connected).
// Never mounted in test or production.
if (config.isDevelopment) router.use('/dev', paymentRoutes.dev);

module.exports = router;
