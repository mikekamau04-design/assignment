'use strict';

/**
 * A small in-process scheduler for periodic maintenance jobs.
 *
 * Each job is safe to run on several API servers at once (the jobs lock rows
 * with FOR UPDATE SKIP LOCKED), and a job never overlaps with itself. The
 * Redis-backed job queue arrives with notifications (Phase 15); these jobs move
 * onto it unchanged.
 */

const logger = require('../utils/logger');
const orders = require('../services/order.service');
const dispatch = require('../services/dispatch.service');
const payments = require('../services/payment.service');
const settlement = require('../services/settlement.service');
const wallets = require('../services/wallet.service');
const warehouseEtl = require('../warehouse/etl');
const notifications = require('../services/notification.service');
const deliveries = require('../services/delivery.service');
const detector = require('../services/security/detector.service');
const securityMaintenance = require('../services/security/maintenance.service');
const config = require('../config');

const JOBS = [
  { name: 'expire-unpaid-orders', everyMs: 60_000, run: () => orders.expireUnpaidOrders() },
  { name: 'expire-vendor-acceptance', everyMs: 60_000, run: () => orders.expireVendorAcceptance() },
  // Offers last ~30 s, so rider dispatch runs often.
  { name: 'expire-rider-offers', everyMs: 10_000, run: () => dispatch.expireOffers() },
  { name: 'dispatch-deliveries', everyMs: 10_000, run: () => dispatch.dispatchPending() },
  // Payments whose callback is late or lost are checked with M-Pesa directly.
  { name: 'reconcile-payments', everyMs: 15_000, run: () => payments.reconcilePending() },
  { name: 'create-refunds', everyMs: 30_000, run: () => settlement.createDueRefunds() },
  { name: 'pay-refunds', everyMs: 30_000, run: () => settlement.processRefunds() },
  { name: 'check-card-refunds', everyMs: 5 * 60_000, run: () => settlement.checkCardRefunds() },
  { name: 'pay-withdrawals', everyMs: 30_000, run: () => wallets.processWithdrawals() },
  // Push notifications to phones (the in-app inbox and live events are instant).
  { name: 'push-notifications', everyMs: 5_000, run: () => notifications.pushNotifications() },
  { name: 'pickup-reminders', everyMs: 60_000, run: () => deliveries.remindPickups() },
  // Security Center: traffic spikes, expired blocks, and deleting old sign-in records.
  { name: 'traffic-spike-check', everyMs: 60_000, run: async () => ((await detector.checkTrafficSpike()) ? 1 : 0) },
  { name: 'security-maintenance', everyMs: 60 * 60_000, run: () => securityMaintenance.run() },
  // Copies new data into the analytics warehouse (Data & Intelligence).
  {
    name: 'warehouse-etl',
    everyMs: config.warehouse.etlIntervalMinutes * 60_000,
    run: async () => {
      const r = await warehouseEtl.run({ trigger: 'SCHEDULED' });
      if (r.status === 'FAILED') throw new Error(r.error);
      return 0;
    },
  },
];

const timers = [];

function start() {
  for (const job of JOBS) {
    let running = false;
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        const count = await job.run();
        if (count) logger.info({ job: job.name, count }, 'Scheduled job processed items');
      } catch (err) {
        logger.error({ err, job: job.name }, 'Scheduled job failed');
      } finally {
        running = false;
      }
    };
    timers.push(setInterval(tick, job.everyMs));
  }
  logger.info(`Scheduler started (${JOBS.map((j) => j.name).join(', ')})`);
}

function stop() {
  while (timers.length) clearInterval(timers.pop());
}

module.exports = { start, stop, JOBS };
