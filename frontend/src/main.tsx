import { lazy, StrictMode, Suspense, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation } from "react-router";
import { Layout } from "./components/Layout";
import { AuthProvider, useAuth } from "./lib/auth";
import { Account } from "./pages/Account";
import { EventPage } from "./pages/EventPage";
import { PromoterPanel } from "./pages/PromoterPanel";
import { TicketPage } from "./pages/TicketPage";
import { EventTicketsPage } from "./pages/EventTicketsPage";
import { ForgotPassword, ResetPassword } from "./pages/Password";
import { Privacy, Terms } from "./pages/Legal";
import { AccountData } from "./pages/AccountData";
import { Home } from "./pages/Home";
import { Login } from "./pages/Login";
import { OrderPage } from "./pages/OrderPage";
import { Receipt } from "./pages/Receipt";
import { Register } from "./pages/Register";
import "./index.css";

// Áreas de produtor, portaria e administração carregam à parte: quem só compra não baixa esse código.
const named = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) =>
  lazy(() => load().then((m) => ({ default: m[name] })));
const Admin = named(() => import("./pages/admin/Admin"), "Admin");
const EventEditor = named(() => import("./pages/producer/EventEditor"), "EventEditor");
const ProducerHome = named(() => import("./pages/producer/ProducerHome"), "ProducerHome");
const EventSales = named(() => import("./pages/producer/EventSales"), "EventSales");
const Finance = named(() => import("./pages/producer/Finance"), "Finance");
const Team = named(() => import("./pages/producer/Team"), "Team");
const Promoters = named(() => import("./pages/producer/Promoters"), "Promoters");
const DoorHome = named(() => import("./pages/door/Door"), "DoorHome");
const DoorScanner = named(() => import("./pages/door/Door"), "DoorScanner");

// Só mostra a página para quem está logado; os demais vão para o login e voltam depois.
function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <p className="px-4 py-12 text-center text-zinc-500">Carregando…</p>;
  if (!user) return <Navigate to="/entrar" replace state={{ from: location.pathname }} />;
  return <Suspense fallback={<p className="px-4 py-12 text-center text-zinc-500">Carregando…</p>}>{children}</Suspense>;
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

// Em produção, o service worker guarda o site para abrir sem internet (portaria).
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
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
            <Route path="esqueci-senha" element={<ForgotPassword />} />
            <Route path="redefinir-senha" element={<ResetPassword />} />
            <Route path="termos" element={<Terms />} />
            <Route path="privacidade" element={<Privacy />} />
            <Route path="conta/dados" element={<RequireAuth><AccountData /></RequireAuth>} />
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
            <Route path="pedidos/:id/comprovante" element={<RequireAuth><Receipt /></RequireAuth>} />
            <Route path="produtor" element={<RequireAuth><ProducerHome /></RequireAuth>} />
            <Route path="produtor/eventos/novo" element={<RequireAuth><EventEditor key="novo" /></RequireAuth>} />
            <Route path="produtor/eventos/:id" element={<RequireAuth><EventEditor /></RequireAuth>} />
            <Route path="produtor/eventos/:id/vendas" element={<RequireAuth><EventSales /></RequireAuth>} />
            <Route path="produtor/financeiro" element={<RequireAuth><Finance /></RequireAuth>} />
            <Route path="produtor/equipe" element={<RequireAuth><Team /></RequireAuth>} />
            <Route path="produtor/promoters" element={<RequireAuth><Promoters /></RequireAuth>} />
            <Route path="promoter" element={<RequireAuth><PromoterPanel /></RequireAuth>} />
            <Route path="ingressos/:id" element={<RequireAuth><TicketPage /></RequireAuth>} />
            <Route path="ingressos/evento/:eventId" element={<RequireAuth><EventTicketsPage /></RequireAuth>} />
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
