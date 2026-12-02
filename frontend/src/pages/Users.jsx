import { useEffect, useState } from "react";
import { api, formatDay, roleLabel } from "../api.js";
import { useAuth } from "../auth.js";
import { Banner, Empty, Modal } from "../ui.jsx";

export default function Users() {
  const { user } = useAuth();
  const [users, setUsers] = useState([]);
  const [districts, setDistricts] = useState([]);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);

  function load() {
    api("/api/users").then((result) => setUsers(result.users)).catch((err) => setError(err.message));
  }

  useEffect(() => {
    load();
    api("/api/meta").then((result) => setDistricts(result.districts)).catch(() => {});
  }, []);

  async function remove(account) {
    if (!window.confirm(`Remove ${account.username}?`)) return;
    try {
      await api(`/api/users/${account.id}`, { method: "DELETE" });
      load();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="page">
      <Banner
        title="Users"
        meta="Admin can create accounts. Statewide view sees every district. A district user sees only that district."
        action={<button type="button" className="navy-btn" onClick={() => setOpen(true)}>Add user</button>}
      />
      {error ? <div className="form-error">{error}</div> : null}
      <section className="panel">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Username</th>
                <th>Access</th>
                <th>District</th>
                <th>Created</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {users.map((account) => (
                <tr key={account.id}>
                  <td>{account.full_name}</td>
                  <td>{account.username}</td>
                  <td>{roleLabel(account.role)}</td>
                  <td>{account.district || "All districts"}</td>
                  <td>{formatDay(account.created_at)}</td>
                  <td>
                    {account.id === user.id ? "You" : (
                      <button type="button" onClick={() => remove(account)}>Remove</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {users.length === 0 ? <Empty>No users yet.</Empty> : null}
        </div>
      </section>
      {open ? (
        <AddUser
          districts={districts}
          onClose={() => setOpen(false)}
          onDone={() => { setOpen(false); load(); }}
        />
      ) : null}
    </div>
  );
}

function AddUser({ districts, onClose, onDone }) {
  const [fullName, setFullName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState("district");
  const [district, setDistrict] = useState(districts[0] || "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/api/users", {
        method: "POST",
        body: JSON.stringify({ fullName, username, password, role, district }),
      });
      onDone();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Add user" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <label>
          Full name
          <input value={fullName} onChange={(event) => setFullName(event.target.value)} required />
        </label>
        <label>
          Username
          <input value={username} onChange={(event) => setUsername(event.target.value)} required />
        </label>
        <label>
          Password
          <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={6} />
        </label>
        <label>
          Access
          <select value={role} onChange={(event) => setRole(event.target.value)}>
            <option value="admin">Admin — full control</option>
            <option value="bredaadmin">Statewide view — all districts, view only</option>
            <option value="district">District view — one district</option>
          </select>
        </label>
        {role === "district" ? (
          <label>
            District
            <select value={district} onChange={(event) => setDistrict(event.target.value)}>
              {districts.map((item) => <option key={item}>{item}</option>)}
            </select>
          </label>
        ) : null}
        {error ? <div className="form-error">{error}</div> : null}
        <button className="primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Create user"}</button>
      </form>
    </Modal>
  );
}
