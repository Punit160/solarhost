import { useMemo, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { clearSession, getStoredUser, saveSession } from "./api.js";
import { AuthContext, useAuth } from "./auth.js";
import Layout from "./layout.jsx";
import Alerts from "./pages/Alerts.jsx";
import DeviceDetail from "./pages/DeviceDetail.jsx";
import Devices from "./pages/Devices.jsx";
import Import from "./pages/Import.jsx";
import Login from "./pages/Login.jsx";
import Maintenance from "./pages/Maintenance.jsx";
import PlantDetail from "./pages/PlantDetail.jsx";
import Plants from "./pages/Plants.jsx";
import Reports from "./pages/Reports.jsx";
import Users from "./pages/Users.jsx";

function RequireAuth({ children }) {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  return children;
}

function RequireAdmin({ children }) {
  const { user } = useAuth();
  if (user?.role !== "admin") return <Navigate to="/plants" replace />;
  return children;
}

export default function App() {
  const [user, setUser] = useState(() => getStoredUser());

  const auth = useMemo(() => ({
    user,
    signIn(nextUser, token) {
      saveSession(token, nextUser);
      setUser(nextUser);
    },
    signOut() {
      clearSession();
      setUser(null);
    },
  }), [user]);

  return (
    <AuthContext.Provider value={auth}>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={user ? <Navigate to="/plants" replace /> : <Login />} />
          <Route
            element={(
              <RequireAuth>
                <Layout />
              </RequireAuth>
            )}
          >
            <Route path="/" element={<Navigate to="/plants" replace />} />
            <Route path="/plants" element={<Plants />} />
            <Route path="/plants/:id" element={<PlantDetail />} />
            <Route path="/plants/:id/maintenance" element={<RequireAdmin><Maintenance /></RequireAdmin>} />
            <Route path="/plants/:id/devices/:deviceId" element={<DeviceDetail />} />
            <Route path="/devices" element={<Devices />} />
            <Route path="/alerts" element={<Alerts />} />
            <Route path="/reports" element={<Reports />} />
            <Route path="/import" element={<RequireAdmin><Import /></RequireAdmin>} />
            <Route path="/users" element={<RequireAdmin><Users /></RequireAdmin>} />
          </Route>
          <Route path="*" element={<Navigate to={user ? "/plants" : "/login"} replace />} />
        </Routes>
      </BrowserRouter>
    </AuthContext.Provider>
  );
}
