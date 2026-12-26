'use strict';
// Stands in for a capability that has no live provider in production. Every call is refused, so production can never
// fall back to the sandbox and approve an identity, a bill or a debit that did not really happen.
const { ProviderError } = require('./http');
class OffProvider { constructor() { this.name = 'off'; this.live = true; } }
for (const m of ['billCatalog', 'validateBill', 'payBill', 'verifyBill', 'identity', 'liveness', 'document', 'businessLookup', 'creditReport', 'createMandate', 'mandateStatus', 'cancelMandate', 'debit', 'verifyCharge'])
  OffProvider.prototype[m] = async function () { throw new ProviderError('off', `${m} is not available: no provider is configured`, { retryable: false }); };
module.exports = { OffProvider };
