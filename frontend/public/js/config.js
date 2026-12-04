// ============================================
// Global Config — Environment and URIs
// ============================================

// Detect environment to pick the correct API base
const isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
const isRender = window.location.hostname.includes('onrender.com');

// Local dev / Express server → relative /api or localhost:3000/api
// External hosting → fallback to Render backend
let API_URL;
if (window.location.port === '3000' || isRender) {
  API_URL = "/api";
} else if (isLocal) {
  API_URL = "http://localhost:3000/api";
} else {
  API_URL = "https://budgetbukas-api.onrender.com/api";
}

// Attach to window for global access
window.API_URL = API_URL;

// Organizational Hierarchy Definition
const POSITION_HIERARCHY = {
  "President": 1,
  "Governor": 2,
  "Adviser": 3,
  "Vice President for Internal Affairs": 4,
  "Vice President for External Affairs": 5,
  "General Secretary": 6,
  "Deputy Secretary": 7,
  "Auditor": 8,
  "Treasurer": 9,
  "Business Manager": 10,
  "4th Year Representative": 11,
  "3rd Year Representative": 12,
  "2nd Year Representative": 13,
  "1st Year Representative": 14,
  "Creatives and Branding Head": 15,
  "Creatives and Branding Member": 16,
  "Media Committee Head": 17,
  "Media Committee Member": 18,
  "DRRM Committee Head": 19,
  "DRRM Committee Member": 20,
  "Technical Head Committee": 21,
  "Technical Committee Member": 22,
  "Member": 23,
  "Developer": 24
};

window.POSITION_HIERARCHY = POSITION_HIERARCHY;

/**
 * Sorts an array of users by their position hierarchy
 */
window.sortUsersByHierarchy = (users) => {
  return [...users].sort((a, b) => {
    const rankA = POSITION_HIERARCHY[a.position] || 99;
    const rankB = POSITION_HIERARCHY[b.position] || 99;
    
    if (rankA !== rankB) {
      return rankA - rankB;
    }
    
    // Secondary sort by name
    return (a.name || "").localeCompare(b.name || "");
  });
};
