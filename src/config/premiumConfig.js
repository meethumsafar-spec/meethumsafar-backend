
export const PREMIUM_CONFIG = {
  free: {
    planId: "free",
    name: "Free",
    limits: {
      likesPerDay: 5,
      superLikesPerMonth: 2,
    },
    features: {
      like: true,
      superLike: true,
      rewind: false,
      skipProfile: true,
      viewLikes: false,
      viewMatches: false,
      profileBoost: false,
      premiumFilters: false,
    },
  },
  premiumPlans: [
    {
      planId: "premium_1_month",
      name: "1 Month",
      durationMonths: 1,
      price: 499,
      currency: "INR",
      active: true,
    },
    {
      planId: "premium_3_months",
      name: "3 Months",
      durationMonths: 3,
      price: 1199,
      currency: "INR",
      active: true,
    },
    {
      planId: "premium_12_months",
      name: "12 Months",
      durationMonths: 12,
      price: 2999,
      currency: "INR",
      active: true,
    },
  ],
  premiumFeatures: {
    unlimitedLikes: true,
    unlimitedSuperLikes: true,
    rewind: true,
    skipProfile: true,
    viewLikes: true,
    viewMatches: true,
    profileBoost: false,
    premiumFilters: true,
  },
  boostPlans: [
    // {
    //   planId: "boost_30_minutes",
    //   name: "30 Minutes",
    //   durationMinutes: 30,
    //   price: null,
    //   currency: "INR",
    //   active: true,
    // },
    {
      planId: "boost_1_hour",
      name: "1 Hour",
      durationMinutes: 60,
      price: null,
      currency: "INR",
      active: true,
    },
    {
      planId: "boost_3_hours",
      name: "3 Hours",
      durationMinutes: 180,
      price: null,
      currency: "INR",
      active: true,
    },
    {
      planId: "boost_24_hours",
      name: "24 Hours",
      durationMinutes: 1440,
      price: null,
      currency: "INR",
      active: true,
    },
    {
      planId: "boost_custom",
      name: "Coming Soon",
      durationMinutes: null,
      price: null,
      currency: "INR",
      active: false,
    },
  ],
};

export const getPlanFeatures = (planType = "free") => ({
  ...PREMIUM_CONFIG.free.features,
  ...(planType === "premium" ? PREMIUM_CONFIG.premiumFeatures : {}),
});

export const getPlanById = (planId) =>
  PREMIUM_CONFIG.premiumPlans.find((plan) => plan.planId === planId) || null;

export const getBoostPlanById = (planId) =>
  PREMIUM_CONFIG.boostPlans.find((plan) => plan.planId === planId) || null;