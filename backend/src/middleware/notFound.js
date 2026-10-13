'use strict';

const AppError = require('../utils/AppError');

function notFound(req, res, next) {
  next(new AppError('ROUTE_NOT_FOUND'));
}

module.exports = notFound;
