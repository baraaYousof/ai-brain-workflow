// Stable public facade. Feature record mechanics live together under feature/ so
// reviewers can enter through one API without mixing CLI parsing with the state machine.
export {
  FEATURE_STATUSES,
  FEATURE_WORK_AUTHORITY,
  FEATURE_WORK_LIMITS,
  SCOPE_FLAG_NAMES,
  FeatureWorkError,
  canonicalFeatureJson,
  createFeatureWorkService,
  normalizeFeatureText,
  validateFeatureStartInput,
} from "./feature/service.mjs";
