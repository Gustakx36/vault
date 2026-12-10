export interface AuthTokenPayload {
  id: number;
  username: string;
}

export interface UserAccess {
  id: number;
  username: string;
  role: string;
  folders: string[];
  videos: string[];
}

export interface UserPreferences {
  subColor?: string;
  subSize?: number;
  subPos?: number;
  subLang?: string;
  audioLang?: string;
}
