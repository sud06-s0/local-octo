// src/components/layout/TopBar.tsx
// Top bar: "Here's your overview for:" business picker (with Add business for agency logins) and the account menu.

import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import {
  Check,
  ChevronDown,
  CreditCard,
  LogOut,
  Menu,
  Plus,
  RefreshCw,
  Search,
  Settings,
} from "lucide-react";
import { Dropdown, MenuItem } from "./Dropdown";
import { brand } from "../../config/brand";
import { useStore } from "../../store/AppStore";
import { useAuth } from "../../store/AuthProvider";
import { useToast } from "../ui/Toast";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/primitives";
import {
  BusinessDetailsForm,
  businessDetailsValid,
  type BusinessDetails,
} from "../BusinessDetailsForm";
import { AccountSettings } from "../AccountSettings";
import { cn, initials } from "../../lib/utils";
import { InviteLinks } from "../InviteLinks";

function BusinessBadge({
  name,
  className,
}: {
  name: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "flex size-8 shrink-0 items-center justify-center rounded-full bg-brand-50 text-[11px] font-semibold text-brand-800 ring-1 ring-brand-100",
        className,
      )}
    >
      {initials(name) || brand.shortName}
    </span>
  );
}

export function TopBar({ onMenu }: { onMenu: () => void }) {
  const navigate = useNavigate();
  const {
    state,
    mode,
    businesses,
    activeBusinessId,
    switchBusiness,
    createBusiness,
    resetDemo,
    refreshBusinesses,
  } = useStore();
  const { user, signOut, isAgency } = useAuth();
  const toast = useToast();
  const [accountOpen, setAccountOpen] = useState(false);
  // Search in the business dropdown
  const [bizQuery, setBizQuery] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  // The Businesses page's "Add a business" button opens this same dialog
  useEffect(() => {
    const open = () => {
      setDraft({ name: "", address: "", reviewLink: "", mapsUrl: "" });
      setAddOpen(true);
    };
    window.addEventListener("lo:add-business", open);
    return () => window.removeEventListener("lo:add-business", open);
  }, []);
  const [addMode, setAddMode] = useState<"invite" | "manual">("invite");
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<BusinessDetails>({
    name: "",
    address: "",
    reviewLink: "",
    mapsUrl: "",
  });
  const business = state.settings.business;

  return (
    <header className="sticky top-0 z-30 border-b border-line bg-white/95 backdrop-blur print:hidden">
      <div className="flex h-16 items-center gap-3 px-4 sm:px-6 lg:h-[82px] lg:px-8">
        <button
          onClick={onMenu}
          className="-ml-1 rounded-lg p-2 hover:bg-canvas lg:hidden"
          aria-label="Open menu"
        >
          <Menu className="size-5" />
        </button>

        <span className="hidden text-[15px] text-muted md:inline">
          Here's your overview for:
        </span>
        <Dropdown
          trigger={() => (
            <button className="flex min-w-0 max-w-[340px] items-center gap-2.5 rounded-lg border border-line bg-white px-3 py-2 text-left hover:border-brand-200 sm:min-w-[260px]">
              <BusinessBadge name={business.name} />
              <span className="min-w-0 flex-1 truncate text-[15px] text-ink">
                {business.name}
              </span>
              <ChevronDown className="size-5 shrink-0 text-muted" />
            </button>
          )}
        >
          {(close) => (
            <>
              <p className="px-3 pb-1 pt-1.5 text-xs font-medium uppercase tracking-wide text-muted">
                Businesses
              </p>
              <div className="px-2 pb-2 pt-1">
                <label className="flex h-10 items-center gap-2 rounded-lg border border-line bg-white px-3 focus-within:border-brand-500 focus-within:ring-3 focus-within:ring-brand-100">
                  <Search className="size-4 shrink-0 text-muted" />
                  <input
                    autoFocus
                    value={bizQuery}
                    onChange={(e) => setBizQuery(e.target.value)}
                    onKeyDown={(e) => {
                      // Enter opens the first match
                      if (e.key !== "Enter") return;
                      const q = bizQuery.trim().toLowerCase();
                      const first = businesses.find(
                        (b) => !q || b.name.toLowerCase().includes(q),
                      );
                      if (!first) return;
                      close();
                      setBizQuery("");
                      switchBusiness(first.id);
                    }}
                    placeholder="Search businesses…"
                    aria-label="Search businesses"
                    className="min-w-0 flex-1 bg-transparent text-[15px] text-ink outline-none placeholder:text-muted"
                  />
                </label>
              </div>
              <div className="max-h-72 overflow-y-auto">
                {businesses
                  .filter(
                    (b) =>
                      !bizQuery.trim() ||
                      (b.id === activeBusinessId ? business.name : b.name)
                        .toLowerCase()
                        .includes(bizQuery.trim().toLowerCase()),
                  )
                  .map((b) => {
                    const name =
                      b.id === activeBusinessId ? business.name : b.name;
                    return (
                      <MenuItem
                        key={b.id}
                        onClick={() => {
                          close();
                          setBizQuery("");
                          switchBusiness(b.id);
                        }}
                      >
                        <BusinessBadge
                          name={name}
                          className="size-6 text-[10px]"
                        />
                        <span className="flex-1 truncate">{name}</span>
                        {b.id === activeBusinessId && (
                          <Check className="size-4 text-brand-800" />
                        )}
                      </MenuItem>
                    );
                  })}
                {bizQuery.trim() &&
                  !businesses.some((b) =>
                    (b.id === activeBusinessId ? business.name : b.name)
                      .toLowerCase()
                      .includes(bizQuery.trim().toLowerCase()),
                  ) && (
                    <p className="px-3 py-2 text-sm text-muted">
                      No business matches "{bizQuery.trim()}"
                    </p>
                  )}
              </div>
              {isAgency && (
                <MenuItem
                  onClick={() => {
                    close();
                    if (mode === "demo")
                      return toast(
                        "Adding businesses works once Supabase is connected",
                      );
                    setDraft({
                      name: "",
                      address: "",
                      reviewLink: "",
                      mapsUrl: "",
                    });
                    setAddOpen(true);
                  }}
                >
                  <Plus className="size-4 text-muted" /> Add business
                </MenuItem>
              )}
            </>
          )}
        </Dropdown>

        <div className="ml-auto">
          <Dropdown
            align="right"
            trigger={() => (
              <button
                className="flex size-10 items-center justify-center rounded-full bg-brand-700 text-[15px] font-medium text-white hover:bg-brand-800"
                aria-label="Account menu"
              >
                {(initials(user.name) || "U").slice(0, 1)}
              </button>
            )}
          >
            {(close) => (
              <>
                <div className="border-b border-line px-3 pb-2 pt-1">
                  <p className="truncate text-sm font-medium text-ink">
                    {user.name}
                  </p>
                  <p className="truncate text-xs text-muted">{user.email}</p>
                </div>
                <MenuItem
                  onClick={() => {
                    close();
                    setAccountOpen(true);
                  }}
                >
                  <Settings className="size-4 text-muted" /> Account settings
                </MenuItem>
                <MenuItem
                  onClick={() => {
                    close();
                    toast("Billing is managed through Cashfree");
                  }}
                >
                  <CreditCard className="size-4 text-muted" /> Billing
                </MenuItem>
                {mode === "demo" && (
                  <MenuItem
                    onClick={() => {
                      close();
                      resetDemo();
                      toast("Sample data restored");
                    }}
                  >
                    <RefreshCw className="size-4 text-muted" /> Reset sample
                    data
                  </MenuItem>
                )}
                <div className="my-1 h-px bg-line" />
                <MenuItem
                  danger
                  onClick={() => {
                    close();
                    if (mode === "demo") toast("Signed out (demo)");
                    else signOut();
                  }}
                >
                  <LogOut className="size-4" /> Sign out
                </MenuItem>
              </>
            )}
          </Dropdown>
        </div>
      </div>

      <AccountSettings
        open={accountOpen}
        onClose={() => setAccountOpen(false)}
      />
      <Modal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title="Add business"
        footer={
          addMode === "invite" && mode === "live" ? (
            <Button variant="outline" onClick={() => setAddOpen(false)}>
              Close
            </Button>
          ) : (
            <>
              <Button variant="outline" onClick={() => setAddOpen(false)}>
                Cancel
              </Button>
              <Button
                disabled={!businessDetailsValid(draft) || busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await createBusiness({
                      name: draft.name.trim(),
                      address: draft.address.trim(),
                      reviewLink: draft.reviewLink.trim(),
                      mapsUrl: draft.mapsUrl.trim(),
                    });
                    setAddOpen(false);
                    toast(`${draft.name.trim()} created`);
                    navigate("/setup"); // onboarding steps for the new business
                  } catch {
                    /* error toast shown by the store */
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {busy ? "Creating…" : "Create"}
              </Button>
            </>
          )
        }
      >
        {mode === "live" && (
          <div className="mb-4 grid grid-cols-2 gap-1 rounded-lg bg-canvas p-1 ring-1 ring-line">
            {(
              [
                ["invite", "Invite owner with Google"],
                ["manual", "Add manually"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                onClick={() => setAddMode(k)}
                className={cn(
                  "rounded-md px-3 py-2 text-sm font-medium",
                  addMode === k
                    ? "bg-white text-ink shadow-sm ring-1 ring-line"
                    : "text-muted hover:text-ink",
                )}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {addMode === "invite" && mode === "live" ? (
          <InviteLinks onUsed={() => void refreshBusinesses()} />
        ) : (
          <BusinessDetailsForm value={draft} onChange={setDraft} />
        )}
      </Modal>
    </header>
  );
}
