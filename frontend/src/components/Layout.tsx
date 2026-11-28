import { Link, NavLink, Outlet, useNavigate } from "react-router";
import { useAuth } from "../lib/auth";

const navLink = ({ isActive }: { isActive: boolean }) =>
  `rounded-lg px-3 py-2 font-medium hover:bg-zinc-100 ${isActive ? "text-brand-700" : "text-zinc-700"}`;

export function Layout() {
  const { user, loading, logout } = useAuth();
  const navigate = useNavigate();

  async function handleLogout() {
    await logout();
    navigate("/");
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="border-b border-zinc-200 bg-white print:hidden">
        <div className="mx-auto flex min-h-16 max-w-5xl flex-wrap items-center justify-between gap-x-4 px-4 py-2">
          <Link to="/" className="text-lg font-bold tracking-tight text-brand-600">
            Ticket Foco
          </Link>
          <nav className="flex flex-wrap items-center gap-1 text-sm">
            {loading ? null : user ? (
              <>
                {user.is_platform_admin ? (
                  <NavLink to="/admin" className={navLink}>
                    Administração
                  </NavLink>
                ) : null}
                <NavLink to="/produtor" className={navLink}>
                  Área do produtor
                </NavLink>
                <NavLink to="/conta" className={navLink}>
                  Minha conta
                </NavLink>
                <button onClick={handleLogout} className="cursor-pointer rounded-lg px-3 py-2 font-medium text-zinc-700 hover:bg-zinc-100">
                  Sair
                </button>
              </>
            ) : (
              <>
                <NavLink to="/entrar" className={navLink}>
                  Entrar
                </NavLink>
                <Link to="/cadastro" className="btn-primary btn-sm">
                  Criar conta
                </Link>
              </>
            )}
          </nav>
        </div>
      </header>

      <main className="flex-1">
        <Outlet />
      </main>

      <footer className="border-t border-zinc-200 bg-white print:hidden">
        <div className="mx-auto flex max-w-5xl flex-wrap justify-between gap-2 px-4 py-6 text-sm text-zinc-500">
          <span>Ticket Foco · Feira de Santana e região</span>
          <div className="flex flex-wrap gap-4">
            <Link to="/termos" className="hover:text-zinc-800 hover:underline">
              Termos de Uso
            </Link>
            <Link to="/privacidade" className="hover:text-zinc-800 hover:underline">
              Privacidade
            </Link>
            <Link to="/produtor" className="hover:text-zinc-800 hover:underline">
              Quero vender ingressos
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
