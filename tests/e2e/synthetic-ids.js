// Synthetic values that a real-model run is told to pass to the fake Crashlytics tools, which enforce their input
// schemas. Shared by every prompt so the ids live in one place.
export const SYNTHETIC_APP_ID = '1:123456789012:android:0a1b2c3d4e5f6a7b';
export const SYNTHETIC_ISSUE_ID = '5f2c9a7d3e1b4c6a8f0e2d4b6a8c0e1f';
export const SYNTHETIC_IDS_PROMPT = `Use appId ${SYNTHETIC_APP_ID} and issueId ${SYNTHETIC_ISSUE_ID}.`;
