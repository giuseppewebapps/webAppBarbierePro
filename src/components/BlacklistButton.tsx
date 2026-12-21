import { ShieldBan } from 'lucide-react';
import { useIsOwner } from '../hooks/useIsOwner';

/**
 * Pulsante dell'header che apre la Blacklist (evento `open-blacklist`, gestito da BarberDashboard).
 * Visibile SOLO al Titolare: per lo staff non viene renderizzato nulla.
 * Sta in un componente a parte perche App.tsx e il provider di AuthContext e quindi
 * non puo usare direttamente gli hook che leggono il contesto.
 */
export default function BlacklistButton() {
  const { isOwner, loading } = useIsOwner();
  if (loading || !isOwner) return null;

  return (
    <div className="relative group">
      <button
        onClick={() => window.dispatchEvent(new CustomEvent('open-blacklist'))}
        className="p-2 text-gray-400 hover:text-white transition-colors flex items-center justify-center"
      >
        <ShieldBan size={20} />
      </button>
      <div className="absolute top-full left-1/2 -translate-x-1/2 mt-2 px-2 py-1 bg-white text-black text-[10px] font-bold rounded opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap pointer-events-none shadow-xl border border-gray-100">
        Blacklist
      </div>
    </div>
  );
}
