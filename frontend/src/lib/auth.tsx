import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, ApiError, setAccount, type User } from "./api";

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
/** Marca, para a aba recarregada, que a conta mudou por causa de outra aba. */
export const SWITCHED = "auth:switched";

/** Recarrega a página para mostrar a conta que está de fato conectada. */
function reloadForAccountChange() {
  try {
    sessionStorage.setItem(SWITCHED, "1");
  } catch {
    /* sem armazenamento */
  }
  window.location.reload();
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

  // Conta que as chamadas desta aba esperam. Com a conta errada, o servidor recusa e a página recarrega.
  useEffect(() => {
    if (!loading) setAccount(user?.id ?? null, reloadForAccountChange);
  }, [user, loading]);

  // Outra aba entrou, saiu ou trocou de conta: o cookie mudou para todas.
  useEffect(() => {
    if (loading) return;
    const onStorage = (e: StorageEvent) => {
      if (e.key !== CACHE) return;
      const other = e.newValue ? (JSON.parse(e.newValue) as User).id : null;
      if (other !== (user?.id ?? null)) reloadForAccountChange();
    };
    // Ao voltar para a aba, confere com o servidor (cobre outra janela ou um login que expirou).
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      api
        .me()
        .then((r) => r.user.id !== user?.id && reloadForAccountChange())
        .catch((e) => {
          if (e instanceof ApiError && e.status === 401 && user) reloadForAccountChange();
        });
    };
    window.addEventListener("storage", onStorage);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("storage", onStorage);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [user, loading]);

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
