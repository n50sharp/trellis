// Package @trellis/fleet: overlord A9 services and minion intake for the fleet work queue.
// Specification references:
// - docs/spec/03-architecture.md A9 (Overlord services: work queue store in fleet.db)
// - specs/009-missions/spec.md design decisions 1, 4, 5 (missions ride the E31 queue)
export * from "./queue/index.ts";
