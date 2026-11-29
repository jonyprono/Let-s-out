import { AdminStatsDashboard } from './AdminStatsDashboard';
import { AdminPendingPanel } from './AdminPendingPanel';

export function AdminDashboardPage() {
  return (
    <>
      {/* Dossiers à traiter en priorité (signalements, déblocages, KYC, ONG, certifications) */}
      <AdminPendingPanel />
      <AdminStatsDashboard />
    </>
  );
}
