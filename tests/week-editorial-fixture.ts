import type { WeeklyEditorialDecision } from "../src/blueprints/social/weekly-planning/channel-plan"

export const weekDecisionFixture = (): WeeklyEditorialDecision => ({
  audience: "სახელოსნოს მფლობელი",
  reach: "ნამუშევარი დაინტერესებულ ხელოსნებს პარტნიორის თანხმობით გავაცნოთ.",
  commercial: { channel: null, offerOrReason: "სახელოსნო დაკეტილია.", nextStepOrReview: "შეკვეთებს გახსნის დღეს დავუბრუნდებით." },
  promotion: { channel: null, budgetGel: 0, rationale: "შეკვეთებს ვერ მივიღებთ.", timingAndReview: "გახსნისას შევაფასებთ." },
})
