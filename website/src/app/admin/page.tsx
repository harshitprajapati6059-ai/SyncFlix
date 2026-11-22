import type { Metadata } from 'next';
import AdminConsole from './AdminConsole';

export const metadata: Metadata = {
  title: 'Admin',
  robots: { index: false, follow: false },
};

/** Password-protected console for the app's API keys. See src/lib/admin. */
export default function AdminPage() {
  return <AdminConsole />;
}
