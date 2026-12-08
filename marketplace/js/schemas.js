/**
 * MatchBrief domain constants. These are the single source of truth for the
 * matching engine, form validators, seed data and the Appwrite schema.
 */

export const CATEGORIES = [
  {
    id: "web_development",
    label: "Web development",
    blurb: "Marketing sites, web apps, CMS builds and performance work.",
    capabilities: [
      "frontend_development",
      "backend_development",
      "cms_build",
      "accessibility",
      "web_performance",
      "api_integration",
    ],
  },
  {
    id: "mobile_apps",
    label: "Mobile apps",
    blurb: "Native and cross-platform apps, from discovery to store launch.",
    capabilities: [
      "ios_development",
      "android_development",
      "cross_platform_apps",
      "mobile_backend",
      "app_store_launch",
      "mobile_ux",
      "api_integration",
    ],
  },
  {
    id: "custom_software",
    label: "Custom software",
    blurb: "Internal tools, platforms, integrations and legacy modernisation.",
    capabilities: [
      "product_discovery",
      "software_architecture",
      "api_development",
      "systems_integration",
      "legacy_modernisation",
      "qa_testing",
    ],
  },
  {
    id: "ux_ui_design",
    label: "UX & UI design",
    blurb: "Research, product design, design systems and accessibility audits.",
    capabilities: [
      "ux_research",
      "ui_design",
      "design_systems",
      "prototyping",
      "usability_testing",
      "accessibility_audit",
    ],
  },
  {
    id: "brand_marketing",
    label: "Brand & marketing",
    blurb: "Positioning, identity, campaigns and marketing operations.",
    capabilities: [
      "brand_strategy",
      "visual_identity",
      "messaging",
      "campaign_management",
      "social_media",
      "marketing_analytics",
    ],
  },
  {
    id: "seo_content",
    label: "SEO & content",
    blurb: "Technical SEO, editorial strategy, copywriting and content ops.",
    capabilities: [
      "technical_seo",
      "content_strategy",
      "copywriting",
      "digital_pr",
      "local_seo",
      "editorial_operations",
    ],
  },
  {
    id: "data_analytics",
    label: "Data & analytics",
    blurb: "Data strategy, pipelines, BI dashboards and analytics setup.",
    capabilities: [
      "data_strategy",
      "bi_dashboards",
      "data_engineering",
      "analytics_implementation",
      "forecasting",
      "data_governance",
    ],
  },
  {
    id: "ai_automation",
    label: "AI & automation",
    blurb: "Workflow automation, model integration and AI governance.",
    capabilities: [
      "ai_strategy",
      "workflow_automation",
      "llm_integration",
      "model_evaluation",
      "ai_governance",
      "process_mining",
    ],
  },
  {
    id: "cloud_devops",
    label: "Cloud & DevOps",
    blurb: "Cloud architecture, CI/CD, observability and cost optimisation.",
    capabilities: [
      "cloud_architecture",
      "ci_cd",
      "containers",
      "observability",
      "cloud_cost_optimisation",
      "security_hardening",
    ],
  },
  {
    id: "cybersecurity",
    label: "Cybersecurity",
    blurb: "Assessments, testing, compliance and incident readiness.",
    capabilities: [
      "security_assessment",
      "penetration_testing",
      "compliance",
      "incident_response",
      "identity_access",
      "security_training",
    ],
  },
  {
    id: "erp_crm",
    label: "ERP & CRM",
    blurb: "Requirements, implementation, migration and adoption support.",
    capabilities: [
      "requirements_analysis",
      "erp_implementation",
      "crm_implementation",
      "data_migration",
      "customisation",
      "training_support",
    ],
  },
  {
    id: "ecommerce",
    label: "Ecommerce",
    blurb: "Storefronts, checkout, catalogues and conversion optimisation.",
    capabilities: [
      "storefront_build",
      "checkout_optimisation",
      "payments_integration",
      "catalogue_management",
      "marketplace_integration",
      "conversion_optimisation",
    ],
  },
  {
    id: "localisation",
    label: "Translation & localisation",
    blurb: "Translation, localisation, transcreation and language QA.",
    capabilities: [
      "translation",
      "software_localisation",
      "transcreation",
      "subtitling",
      "interpretation",
      "language_qa",
    ],
  },
  {
    id: "business_consulting",
    label: "Business consulting",
    blurb: "Market entry, operations, pricing and go-to-market support.",
    capabilities: [
      "market_entry",
      "operations_design",
      "pricing_strategy",
      "go_to_market",
      "process_design",
      "fractional_leadership",
    ],
  },
];

export const CATEGORY_IDS = CATEGORIES.map((category) => category.id);
export const CAPABILITY_IDS = CATEGORIES.flatMap((category) => category.capabilities);

export function getCategory(id) {
  return CATEGORIES.find((category) => category.id === id) || null;
}

export function getCapabilityLabel(id) {
  const labels = {
    frontend_development: "Frontend development",
    backend_development: "Backend development",
    cms_build: "CMS build",
    accessibility: "Accessibility",
    web_performance: "Web performance",
    api_integration: "API integration",
    ios_development: "iOS development",
    android_development: "Android development",
    cross_platform_apps: "Cross-platform apps",
    mobile_backend: "Mobile backend",
    app_store_launch: "App store launch",
    mobile_ux: "Mobile UX",
    product_discovery: "Product discovery",
    software_architecture: "Software architecture",
    api_development: "API development",
    systems_integration: "Systems integration",
    legacy_modernisation: "Legacy modernisation",
    qa_testing: "QA testing",
    ux_research: "UX research",
    ui_design: "UI design",
    design_systems: "Design systems",
    prototyping: "Prototyping",
    usability_testing: "Usability testing",
    accessibility_audit: "Accessibility audit",
    brand_strategy: "Brand strategy",
    visual_identity: "Visual identity",
    messaging: "Messaging",
    campaign_management: "Campaign management",
    social_media: "Social media",
    marketing_analytics: "Marketing analytics",
    technical_seo: "Technical SEO",
    content_strategy: "Content strategy",
    copywriting: "Copywriting",
    digital_pr: "Digital PR",
    local_seo: "Local SEO",
    editorial_operations: "Editorial operations",
    data_strategy: "Data strategy",
    bi_dashboards: "BI dashboards",
    data_engineering: "Data engineering",
    analytics_implementation: "Analytics implementation",
    forecasting: "Forecasting",
    data_governance: "Data governance",
    ai_strategy: "AI strategy",
    workflow_automation: "Workflow automation",
    llm_integration: "LLM integration",
    model_evaluation: "Model evaluation",
    ai_governance: "AI governance",
    process_mining: "Process mining",
    cloud_architecture: "Cloud architecture",
    ci_cd: "CI/CD",
    containers: "Containers",
    observability: "Observability",
    cloud_cost_optimisation: "Cloud cost optimisation",
    security_hardening: "Security hardening",
    security_assessment: "Security assessment",
    penetration_testing: "Penetration testing",
    compliance: "Compliance",
    incident_response: "Incident response",
    identity_access: "Identity & access",
    security_training: "Security training",
    requirements_analysis: "Requirements analysis",
    erp_implementation: "ERP implementation",
    crm_implementation: "CRM implementation",
    data_migration: "Data migration",
    customisation: "Customisation",
    training_support: "Training & support",
    storefront_build: "Storefront build",
    checkout_optimisation: "Checkout optimisation",
    payments_integration: "Payments integration",
    catalogue_management: "Catalogue management",
    marketplace_integration: "Marketplace integration",
    conversion_optimisation: "Conversion optimisation",
    translation: "Translation",
    software_localisation: "Software localisation",
    transcreation: "Transcreation",
    subtitling: "Subtitling",
    interpretation: "Interpretation",
    language_qa: "Language QA",
    market_entry: "Market entry",
    operations_design: "Operations design",
    pricing_strategy: "Pricing strategy",
    go_to_market: "Go-to-market",
    process_design: "Process design",
    fractional_leadership: "Fractional leadership",
  };
  return labels[id] || id;
}

export const BUDGET_BANDS = [
  { id: "under_5k", label: "Under US$5,000", shortLabel: "Under $5k", order: 0 },
  { id: "5k_15k", label: "US$5,000 – US$15,000", shortLabel: "$5k – $15k", order: 1 },
  { id: "15k_50k", label: "US$15,000 – US$50,000", shortLabel: "$15k – $50k", order: 2 },
  { id: "50k_100k", label: "US$50,000 – US$100,000", shortLabel: "$50k – $100k", order: 3 },
  { id: "100k_plus", label: "US$100,000+", shortLabel: "$100k+", order: 4 },
];

export const BUDGET_BAND_IDS = BUDGET_BANDS.map((band) => band.id);

export function getBudgetBand(id) {
  return BUDGET_BANDS.find((band) => band.id === id) || null;
}

export const TIMELINES = [
  { id: "urgent_2w", label: "Within 2 weeks", order: 0 },
  { id: "1_2m", label: "1 – 2 months", order: 1 },
  { id: "2_4m", label: "2 – 4 months", order: 2 },
  { id: "flexible", label: "Flexible / 4+ months", order: 3 },
];

export const TIMELINE_IDS = TIMELINES.map((timeline) => timeline.id);

export const COVERAGE_MODES = [
  { id: "remote_global", label: "Remote, worldwide" },
  { id: "remote_regional", label: "Remote, my region" },
  { id: "hybrid", label: "Hybrid (remote + onsite)" },
  { id: "onsite_local", label: "Onsite, my location" },
];

export const COVERAGE_IDS = COVERAGE_MODES.map((mode) => mode.id);

export const REGIONS = [
  { id: "global", label: "Global" },
  { id: "north_america", label: "North America" },
  { id: "europe", label: "Europe" },
  { id: "mena", label: "Middle East & North Africa" },
  { id: "africa", label: "Sub-Saharan Africa" },
  { id: "apac", label: "Asia-Pacific" },
  { id: "latam", label: "Latin America" },
];

export const REGION_IDS = REGIONS.map((region) => region.id);

export const LANGUAGES = [
  { id: "en", label: "English" },
  { id: "ar", label: "Arabic" },
  { id: "fr", label: "French" },
  { id: "es", label: "Spanish" },
  { id: "de", label: "German" },
  { id: "pt", label: "Portuguese" },
  { id: "zh", label: "Chinese" },
  { id: "ja", label: "Japanese" },
  { id: "hi", label: "Hindi" },
  { id: "other", label: "Other" },
];

export const LANGUAGE_IDS = LANGUAGES.map((language) => language.id);

export const AVAILABILITY_OPTIONS = [
  { id: "immediate", label: "Immediately", order: 0 },
  { id: "2_4w", label: "In 2 – 4 weeks", order: 1 },
  { id: "1_3m", label: "In 1 – 3 months", order: 2 },
  { id: "not_available", label: "Not taking new work", order: 3 },
];

export const AVAILABILITY_IDS = AVAILABILITY_OPTIONS.map((option) => option.id);

export const TEAM_SIZES = [
  { id: "solo", label: "Solo specialist" },
  { id: "2_10", label: "2 – 10 people" },
  { id: "11_50", label: "11 – 50 people" },
  { id: "51_200", label: "51 – 200 people" },
  { id: "200_plus", label: "200+ people" },
];

export const TEAM_SIZE_IDS = TEAM_SIZES.map((size) => size.id);

export const PROVIDER_STATUSES = ["pending", "verified", "suspended"];
export const REQUEST_STATUSES = ["submitted", "matched", "closed", "withdrawn"];
export const MATCH_STATUSES = ["suggested", "intro_requested", "approved", "declined", "expired"];
export const INTRO_STATUSES = ["requested", "approved", "declined", "withdrawn"];
export const ABUSE_REASONS = [
  { id: "spam", label: "Spam or misleading profile" },
  { id: "fraud", label: "Fraud or impersonation" },
  { id: "abuse", label: "Harassment or abusive conduct" },
  { id: "privacy", label: "Privacy violation" },
  { id: "quality", label: "Repeated low-quality outreach" },
  { id: "other", label: "Something else" },
];
export const ABUSE_REASON_IDS = ABUSE_REASONS.map((reason) => reason.id);

export const PLANS = [
  {
    id: "free",
    name: "Free",
    priceLabel: "US$0",
    cadence: "forever",
    includedOpportunities: 3,
    includedIntroRequests: 3,
    features: [
      "Verified public profile",
      "Up to 3 matched opportunities per month",
      "Standard match explanations",
      "Abuse reporting and moderation",
    ],
  },
  {
    id: "growth",
    name: "Growth",
    priceLabel: "US$49",
    cadence: "per month (pilot hypothesis)",
    includedOpportunities: 15,
    includedIntroRequests: 15,
    features: [
      "Everything in Free",
      "15 matched opportunities per month",
      "Saved capability and search presets",
      "CSV export of your opportunity history",
      "More detailed analytics",
    ],
  },
  {
    id: "scale",
    name: "Scale",
    priceLabel: "US$149",
    cadence: "per month (pilot hypothesis)",
    includedOpportunities: 60,
    includedIntroRequests: 60,
    features: [
      "Everything in Growth",
      "60 matched opportunities per month",
      "Multiple team seats (manual pilot setup)",
      "Support response target",
      "Quarterly matching review",
    ],
  },
];

export const PLAN_POLICY =
  "Paid plans never change matching order, scores, eligibility or which buyer sees a provider. Every provider must match the buyer's criteria, and every introduction still requires the buyer's explicit approval.";

export const PLAN_IDS = PLANS.map((plan) => plan.id);

export const PRODUCT = {
  name: "MatchBrief",
  tagline: "Brief once. Meet the right providers.",
  supportEmail: "support@matchbrief.example",
  siteUrl: "https://matchbrief-pilot.onrender.com",
  version: "0.1.0-pilot",
};

export const DISCLAIMERS = {
  independentProviders:
    "Matched providers are independent businesses. MatchBrief is not a party to any contract, does not supervise delivery and does not guarantee sales, results or outcomes.",
  noPayments:
    "Payments are disabled in this pilot. No card is charged and no subscription starts automatically.",
  contactConsent:
    "Your contact details are shared only after you explicitly approve an intro with a specific provider. Providers cannot see your contact details before that approval.",
  estimates:
    "Match scores are relevance signals, not rankings or guarantees. Always review a provider's experience, references and terms before engaging.",
};
