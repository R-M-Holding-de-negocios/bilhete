import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, ApiError, type User } from "./api";

type AuthState = {
  user: User | null;
  loading: boolean; // true enquanto ainda não sabemos se há sessão
  login: (email: string, password: string) => Promise<void>;
  register: (name: string, email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>; // relê os dados da conta (por exemplo, depois de informar o CPF)
};

const AuthContext = createContext<AuthState | null>(null);

// Última conta conectada, para o site abrir sem internet (portaria). Só nome, e-mail e permissões;
// a sessão de verdade continua no cookie, conferida pelo servidor em cada chamada.
const CACHE = "auth:user";
function remember(user: User | null) {
  try {
    if (user) localStorage.setItem(CACHE, JSON.stringify(user));
    else localStorage.removeItem(CACHE);
  } catch {
    /* sem armazenamento */
  }
}
function remembered(): User | null {
  try {
    return JSON.parse(localStorage.getItem(CACHE) ?? "null") as User | null;
  } catch {
    return null;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api
      .me()
      .then((r) => {
        setUser(r.user);
        remember(r.user);
      })
      .catch((e) => {
        if (e instanceof ApiError && e.status === 0) setUser(remembered()); // sem internet
        else if (e instanceof ApiError && e.status === 401) remember(null);
        else console.error(e);
      })
      .finally(() => setLoading(false));
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const u = (await api.login(email, password)).user;
    setUser(u);
    remember(u);
  }, []);

  const register = useCallback(async (name: string, email: string, password: string) => {
    const u = (await api.register(name, email, password)).user;
    setUser(u);
    remember(u);
  }, []);

  const logout = useCallback(async () => {
    await api.logout();
    setUser(null);
    remember(null);
  }, []);

  const refresh = useCallback(async () => {
    const u = (await api.me()).user;
    setUser(u);
    remember(u);
  }, []);

  const value = useMemo(
    () => ({ user, loading, login, register, logout, refresh }),
    [user, loading, login, register, logout, refresh],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth precisa estar dentro de AuthProvider");
  return ctx;
}
