import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation } from "react-router";
import { Layout } from "./components/Layout";
import { AuthProvider, useAuth } from "./lib/auth";
import { Account } from "./pages/Account";
import { Admin } from "./pages/admin/Admin";
import { EventPage } from "./pages/EventPage";
import { EventEditor } from "./pages/producer/EventEditor";
import { ProducerHome } from "./pages/producer/ProducerHome";
import { EventSales } from "./pages/producer/EventSales";
import { Finance } from "./pages/producer/Finance";
import { Team } from "./pages/producer/Team";
import { Home } from "./pages/Home";
import { Login } from "./pages/Login";
import { OrderPage } from "./pages/OrderPage";
import { Register } from "./pages/Register";
import { DoorHome, DoorScanner } from "./pages/door/Door";
import "./index.css";

// Só mostra a página para quem está logado; os demais vão para o login e voltam depois.
function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <p className="px-4 py-12 text-center text-zinc-500">Carregando…</p>;
  if (!user) return <Navigate to="/entrar" replace state={{ from: location.pathname }} />;
  return children;
}

function NotFound() {
  return (
    <div className="mx-auto max-w-5xl px-4 py-24 text-center">
      <h1 className="text-2xl font-bold tracking-tight">Página não encontrada</h1>
      <Link to="/" className="mt-4 inline-block font-medium text-brand-600 hover:underline">
        Voltar para o início
      </Link>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<Home />} />
            <Route path="entrar" element={<Login />} />
            <Route path="cadastro" element={<Register />} />
            <Route
              path="conta"
              element={
                <RequireAuth>
                  <Account />
                </RequireAuth>
              }
            />
            <Route path="e/:slug" element={<EventPage />} />
            <Route path="pedidos/:id" element={<RequireAuth><OrderPage /></RequireAuth>} />
            <Route path="produtor" element={<RequireAuth><ProducerHome /></RequireAuth>} />
            <Route path="produtor/eventos/novo" element={<RequireAuth><EventEditor key="novo" /></RequireAuth>} />
            <Route path="produtor/eventos/:id" element={<RequireAuth><EventEditor /></RequireAuth>} />
            <Route path="produtor/eventos/:id/vendas" element={<RequireAuth><EventSales /></RequireAuth>} />
            <Route path="produtor/financeiro" element={<RequireAuth><Finance /></RequireAuth>} />
            <Route path="produtor/equipe" element={<RequireAuth><Team /></RequireAuth>} />
            <Route path="portaria" element={<RequireAuth><DoorHome /></RequireAuth>} />
            <Route path="portaria/:orgId/:eventId" element={<RequireAuth><DoorScanner /></RequireAuth>} />
            <Route path="admin" element={<RequireAuth><Admin /></RequireAuth>} />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
);
