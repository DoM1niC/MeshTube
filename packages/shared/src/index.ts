import { z } from 'zod';

// --- Health ---

export const healthResponseSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  db: z.boolean(),
  redis: z.boolean(),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;

// --- Fehlerformat ---

export const apiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

// --- Auth ---

export const registerRequestSchema = z.object({
  email: z.email().max(254),
  password: z.string().min(8).max(128),
  displayName: z.string().trim().min(1).max(64),
});
export type RegisterRequest = z.infer<typeof registerRequestSchema>;

export const loginRequestSchema = z.object({
  email: z.email().max(254),
  password: z.string().min(1).max(128),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const publicUserSchema = z.object({
  id: z.string(),
  email: z.string(),
  displayName: z.string(),
  avatarUrl: z.string().nullable(),
  role: z.enum(['admin', 'user']),
  authProvider: z.enum(['local', 'oidc']),
});
export type PublicUser = z.infer<typeof publicUserSchema>;

// --- Instanz-Konfiguration (öffentlich) ---

export const instanceConfigSchema = z.object({
  instanceName: z.string(),
  instanceDescription: z.string(),
  registrationMode: z.enum(['open', 'closed']),
  auth: z.object({
    local: z.boolean(),
    oidc: z.boolean(),
  }),
});
export type InstanceConfig = z.infer<typeof instanceConfigSchema>;

// --- Instanz-Einstellungen (Admin) ---

export const instanceSettingsSchema = z.object({
  instanceName: z.string().trim().min(1).max(64),
  instanceDescription: z.string().max(500),
  registrationMode: z.enum(['open', 'closed']),
  authLocalEnabled: z.boolean(),
  authOidcEnabled: z.boolean(),
  oidcIssuerUrl: z.union([z.url(), z.literal('')]),
  oidcClientId: z.string().max(255),
  oidcClientSecret: z.string().max(512),
  oidcSyncIntervalMinutes: z.number().int().min(5).max(1440),
});
export type InstanceSettings = z.infer<typeof instanceSettingsSchema>;

export const instanceSettingsPatchSchema = instanceSettingsSchema.partial();
export type InstanceSettingsPatch = z.infer<typeof instanceSettingsPatchSchema>;
