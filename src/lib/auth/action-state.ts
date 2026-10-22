export type AuthActionState = {
  status: "idle" | "success" | "error";
  message: string | null;
  fieldErrors?: Record<string, string[]>;
  passwordSetup?: {
    email: string;
    token: string;
    minimumLength: 6 | 12;
  };
  temporaryPasswordReveal?: {
    accountId: string;
    password: string;
  };
  inviteCode?: string;
};

export const initialAuthActionState: AuthActionState = {
  status: "idle",
  message: null,
};
