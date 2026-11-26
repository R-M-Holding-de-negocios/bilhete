import { useAuth } from "../lib/auth";

export function Account() {
  const { user } = useAuth();
  if (!user) return null;

  return (
    <div className="mx-auto max-w-5xl px-4 py-12">
      <h1 className="text-2xl font-bold tracking-tight">Minha conta</h1>

      <dl className="mt-6 divide-y divide-zinc-200 rounded-2xl border border-zinc-200 bg-white">
        <div className="flex justify-between gap-4 px-5 py-4">
          <dt className="text-sm text-zinc-600">Nome</dt>
          <dd className="text-sm font-medium">{user.name}</dd>
        </div>
        <div className="flex justify-between gap-4 px-5 py-4">
          <dt className="text-sm text-zinc-600">E-mail</dt>
          <dd className="text-sm font-medium">{user.email}</dd>
        </div>
      </dl>

      <h2 className="mt-10 text-xl font-semibold tracking-tight">Meus ingressos</h2>
      <div className="mt-4 rounded-2xl border border-dashed border-zinc-300 bg-white px-6 py-12 text-center">
        <p className="font-medium">Você ainda não tem ingressos</p>
        <p className="mt-1 text-sm text-zinc-600">Quando comprar, eles aparecem aqui.</p>
      </div>
    </div>
  );
}
