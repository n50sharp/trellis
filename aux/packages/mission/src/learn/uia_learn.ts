// The plain reason an elevated (administrator) desktop app is refused. The desktop learn session that used to live here
// (R75-8) had no caller outside its own tests and was removed in v1.2.0 H2 (R207); the recorder and the op
// synthesis it drove are still in uia_record.ts. kheira_names.test.ts reads this string to check the owner-facing name.

export const ELEVATED_REASON = "app runs as administrator; Kheira cannot drive it";
