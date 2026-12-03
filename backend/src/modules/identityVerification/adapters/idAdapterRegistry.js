// ============================================
// Government ID Adapter Registry
// Modular factory: add new ID type adapters here without altering workflow logic.
// ============================================
const philsysIdAdapter = require('./philsysIdAdapter');
const driversLicenseAdapter = require('./driversLicenseAdapter');

const ADAPTERS = new Map([
  [philsysIdAdapter.idType, philsysIdAdapter],
  [driversLicenseAdapter.idType, driversLicenseAdapter],
]);

function getAdapter(idType) {
  if (!idType || typeof idType !== 'string') return null;
  return ADAPTERS.get(idType.trim().toLowerCase()) || null;
}

function getSupportedIdTypes() {
  return Array.from(ADAPTERS.values()).map((adapter) => ({
    type: adapter.idType,
    label: adapter.label,
  }));
}

module.exports = {
  getAdapter,
  getSupportedIdTypes,
};

