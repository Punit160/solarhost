import { useEffect, useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
import { roleLabel } from "./api.js";
import { useAuth } from "./auth.js";
import { Icon } from "./icons.jsx";

const links = [
  { to: "/plants", label: "Plants", icon: "plants" },
  { to: "/devices", label: "Devices", icon: "devices" },
  { to: "/alerts", label: "Alerts", icon: "alerts" },
  { to: "/reports", label: "Reports", icon: "reports" },
];

export default function Layout() {
  const auth = useAuth();
  const navigate = useNavigate();
  const [clock, setClock] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setClock(new Date()), 30000);
    return () => clearInterval(timer);
  }, []);

  if (!auth?.user) return null;
  const { user, signOut } = auth;
  const place = user.role === "district" ? user.district : "All Bihar Districts";

  return (
    <div className="shell">
      <aside className="rail">
        <div className="logo" title="Sun Cloud Host"><Icon name="sun" size={18} /></div>
        <nav>
          {links.map((link) => (
            <NavLink key={link.to} to={link.to} title={link.label} className={({ isActive }) => (isActive ? "active" : "")}>
              <Icon name={link.icon} />
              <span>{link.label}</span>
            </NavLink>
          ))}
          {user.role === "admin" ? (
            <NavLink to="/import" title="Import" className={({ isActive }) => (isActive ? "active" : "")}>
              <Icon name="import" />
              <span>Import</span>
            </NavLink>
          ) : null}
          {user.role === "admin" ? (
            <NavLink to="/users" title="Users" className={({ isActive }) => (isActive ? "active" : "")}>
              <Icon name="users" />
              <span>Users</span>
            </NavLink>
          ) : null}
        </nav>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <div className="crumb">
            <strong>Sun Cloud Host</strong>
            <Icon name="pin" size={16} />
            <span>{place}</span>
            <em className="asof">As of {clock.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</em>
          </div>
          <div className="who">
            <span className="avatar">{user.fullName.slice(0, 1)}</span>
            <span>
              <strong>{user.fullName}</strong>
              <em>{roleLabel(user.role)}</em>
            </span>
            <button
              type="button"
              className="power"
              title="Sign out"
              onClick={() => {
                signOut();
                navigate("/login");
              }}
            >
              <Icon name="power" size={16} />
            </button>
          </div>
        </header>
        <main>
          <Outlet />
        </main>
        <footer>
          <span>Sun Cloud Host · Rooftop monitoring</span>
          <span>{place}</span>
        </footer>
      </div>
    </div>
  );
}
