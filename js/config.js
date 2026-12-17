// VERALO (PROJECT ZERO X internal codename) — frontend config
// Brand name confirmed by owner as VERALO (domain/social/trademark checks still recommended).
window.PZX_CONFIG = {
  // Public brand confirmed: VERALO (change only here + backend BRAND_NAME env if ever needed)
  BRAND_NAME: "VERALO",
  BRAND_TAGLINE: "Invoice preparation and validation support across countries.",
  INTERNAL_CODENAME: "PROJECT ZERO X",
  TURNSTILE_SITE_KEY: "",

  // Deployed backend origin (no trailing slash)
  API_BASE_URL: "https://api.YOUR-DOMAIN",


  // Brand colours (CSS variables also set in css/style.css)
  COLORS: {
    forest: "#0E4D45",
    gold: "#F2B544",
    paper: "#FFFDF8",
    ink: "#12201E"
  },

  // Contact channels — owner must replace TODOs with real values.
  // Empty string hides the link in the UI.
  CONTACT: {
    support_email: "TODO-support@example.com",
    fb_page_url: "",          // e.g. https://www.facebook.com/yourpage
    whatsapp_channel_url: "", // e.g. https://whatsapp.com/channel/XXXX
    whatsapp_number: ""       // digits only, e.g. 2547XXXXXXXX for wa.me
  },

  // Assurance tier labels (must match backend)
  ASSURANCE_TIERS: {
    1: { key: "basic", label: "Basic checks", badgeClass: "tier-basic" },
    2: { key: "source_verified", label: "Source-verified", badgeClass: "tier-source" },
    3: { key: "expert_reviewed", label: "Expert-reviewed", badgeClass: "tier-expert" }
  },

  DISCLAIMER: "VERALO is a validation and preparation aid, not tax, legal or accounting advice. Check requirements with a qualified professional."
};
