// Standard public offers. The application and Flitt must quote the same
// amount. Prices are GEL per billing period, credits are per month.
export const SUBSCRIPTION_PLANS = /** @type {const} */ ({
  solo:   { name: "Single",  brandLimit: 1,  monthlyPriceGel: 349,  annualPriceGel: 3490,  visualCredits: 20 },
  studio: { name: "Manager", brandLimit: 3,  monthlyPriceGel: 699,  annualPriceGel: 6990,  visualCredits: 50 },
  agency: { name: "Agency",  brandLimit: 10, monthlyPriceGel: 2099, annualPriceGel: 20990, visualCredits: 150 },
})

// Manager covers 3 brands plus 0–6 paid slots. The tenth brand uses Agency.
export const MANAGER_EXTRA_MONTHLY_GEL = 200
export const MANAGER_EXTRA_ANNUAL_GEL = 2000
export const MANAGER_EXTRA_CREDITS = 15
