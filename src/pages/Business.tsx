// src/pages/Business.tsx
// Business page (agency only while in testing): header with rating and quick links, profile optimization (latest audit),
// setup score (checklist of our own settings), target keywords, notes to train the AI, important cities and the tracking area.
// Keywords, cities, notes and area are saved in businesses.profile_settings and used by posts, videos, the website builder
// and as the default keywords and area for audits.

import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import {
  Check,
  ChevronDown,
  Copy,
  Link2,
  Loader2,
  MapPin,
  PencilLine,
  Plus,
  Settings,
  Sparkles,
  SquarePlus,
  X,
} from "lucide-react";
import { Button, Card, Stars } from "../components/ui/primitives";
import { Modal } from "../components/ui/Modal";
import { Dropdown, MenuItem } from "../components/layout/Dropdown";
import {
  BusinessDetailsForm,
  businessDetailsValid,
  type BusinessDetails,
} from "../components/BusinessDetailsForm";
import { ShortLinkField } from "../components/ShortLinkField";
import {
  AreaPicker,
  type AreaUnit,
  type GeoResult,
  type LatLng,
} from "../components/audit/AreaPicker";
import { useStore } from "../store/AppStore";
import { useToast } from "../components/ui/Toast";
import { db, invokeFn } from "../lib/supabase";
import { cn } from "../lib/utils";

export interface ProfileSettings {
  keywords: string[];
  cities: string[];
  notes: string;
  area: { lat: number; lng: number; areaKm: number; unit: AreaUnit } | null;
}
const EMPTY: ProfileSettings = {
  keywords: [],
  cities: [],
  notes: "",
  area: null,
};
const MAX_KEYWORDS = 20;
const MAX_CITIES = 5;
const KM_PER_MI = 1.609344;
const SIZES_KM = [1, 2, 3, 5, 5.23, 8, 10, 15, 20, 30, 50];

const sizeLabel = (km: number, unit: AreaUnit) => {
  const v = unit === "mi" ? km / KM_PER_MI : km;
  const t =
    v < 10 ? (Math.round(v * 100) / 100).toString() : String(Math.round(v));
  return `${t}×${t} ${unit === "mi" ? "miles" : "km"}`;
};

function Gauge({ value, color }: { value: number | null; color: string }) {
  const v = Math.max(0, Math.min(100, value ?? 0));
  const r = 80;
  const len = Math.PI * r;
  return (
    <div className="relative mx-auto w-56">
      <svg viewBox="0 0 200 115" className="w-full">
        <path
          d="M20 100 A80 80 0 0 1 180 100"
          fill="none"
          stroke="#efeff3"
          strokeWidth="16"
          strokeLinecap="round"
        />
        {value != null && (
          <path
            d="M20 100 A80 80 0 0 1 180 100"
            fill="none"
            stroke={color}
            strokeWidth="16"
            strokeLinecap="round"
            strokeDasharray={`${(v / 100) * len} ${len}`}
          />
        )}
      </svg>
      <p
        className="absolute inset-x-0 bottom-3 text-center text-3xl font-semibold"
        style={{ color }}
      >
        {value == null ? "—" : `${Math.round(v * 10) / 10}%`}
      </p>
    </div>
  );
}

function Chip({ text, onRemove }: { text: string; onRemove: () => void }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md bg-brand-50 px-2 py-1 text-sm text-brand-800">
      {text}
      <button
        onClick={onRemove}
        aria-label={`Remove ${text}`}
        className="text-brand-800/70 hover:text-brand-800"
      >
        <X className="size-3.5" />
      </button>
    </span>
  );
}

export default function Business() {
  const { mode, activeBusinessId, state, google, updateSettings } = useStore();
  const toast = useToast();
  const navigate = useNavigate();
  const business = state.settings.business;
  const [p, setP] = useState<ProfileSettings>(EMPTY);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [audit, setAudit] = useState<
    { score: number | null } | null | undefined
  >(undefined);
  const [photoCount, setPhotoCount] = useState(0);
  const [logo, setLogo] = useState(false);
  const [location, setLocation] = useState<LatLng | null>(null);

  const [kwOpen, setKwOpen] = useState(false);
  const [kwDraft, setKwDraft] = useState("");
  const [suggesting, setSuggesting] = useState(false);
  const [ideas, setIdeas] = useState<string[] | null>(null);
  const [cityDraft, setCityDraft] = useState("");
  const [notesOpen, setNotesOpen] = useState(false);
  const [notesDraft, setNotesDraft] = useState("");
  const [setupOpen, setSetupOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [details, setDetails] = useState<BusinessDetails>({
    name: "",
    address: "",
    reviewLink: "",
    mapsUrl: "",
  });
  // Tracking area being edited (saved with the button)
  const [center, setCenter] = useState<LatLng | null>(null);
  const [areaKm, setAreaKm] = useState(5.23);
  const [unit, setUnit] = useState<AreaUnit>("mi");
  const [savingArea, setSavingArea] = useState(false);

  useEffect(() => {
    if (mode !== "live" || !activeBusinessId) return;
    let off = false;
    setLoaded(false);
    setLoadError("");
    setP(EMPTY);
    setAudit(undefined);
    setIdeas(null);
    setCenter(null);
    Promise.all([
      db()
        .from("businesses")
        .select("profile_settings, post_settings")
        .eq("id", activeBusinessId)
        .maybeSingle(),
      db()
        .from("business_audits")
        .select("report")
        .eq("business_id", activeBusinessId)
        .order("created_at", { ascending: false })
        .limit(1),
      db()
        .from("business_photos")
        .select("id", { count: "exact", head: true })
        .eq("business_id", activeBusinessId),
      invokeFn<{ lat: number | null; lng: number | null }>("audit", {
        action: "center",
        businessId: activeBusinessId,
      }).catch(() => ({ lat: null, lng: null })),
    ]).then(([b, a, ph, loc]) => {
      if (off) return;
      if (b.error)
        setLoadError(
          b.error.message.includes("profile_settings")
            ? "Run the SQL for the business page first (20261203000001_business_profile.sql)."
            : b.error.message,
        );
      const s = {
        ...EMPTY,
        ...((b.data?.profile_settings as Partial<ProfileSettings> | null) ??
          {}),
      };
      setP(s);
      setLogo(
        !!(b.data?.post_settings as { logoUrl?: string } | null)?.logoUrl,
      );
      const r = (a.data?.[0]?.report ?? null) as {
        optimizationScore?: number;
        scores?: { profileScore?: number };
      } | null;
      setAudit(
        r
          ? { score: r.optimizationScore ?? r.scores?.profileScore ?? null }
          : null,
      );
      setPhotoCount(ph.count ?? 0);
      const here =
        loc.lat != null && loc.lng != null
          ? { lat: loc.lat, lng: loc.lng }
          : null;
      setLocation(here);
      if (s.area) {
        setCenter({ lat: s.area.lat, lng: s.area.lng });
        setAreaKm(s.area.areaKm);
        setUnit(s.area.unit ?? "mi");
      } else setCenter(here);
      setLoaded(true);
    });
    return () => {
      off = true;
    };
  }, [mode, activeBusinessId]);

  const save = async (next: ProfileSettings, okMsg?: string) => {
    const prev = p;
    setP(next);
    const { error } = await db()
      .from("businesses")
      .update({ profile_settings: next })
      .eq("id", activeBusinessId!);
    if (error) {
      setP(prev);
      toast(
        error.message.includes("profile_settings")
          ? "Run the SQL for the business page first"
          : error.message,
        "error",
      );
      return false;
    }
    if (okMsg) toast(okMsg);
    return true;
  };

  const addKeywords = (list: string[]) => {
    const out = [...p.keywords];
    for (const raw of list) {
      const k = raw.trim().replace(/\s+/g, " ");
      if (
        k &&
        !out.some((x) => x.toLowerCase() === k.toLowerCase()) &&
        out.length < MAX_KEYWORDS
      )
        out.push(k);
    }
    if (out.length === p.keywords.length) return;
    void save({ ...p, keywords: out });
  };
  const suggest = async () => {
    setSuggesting(true);
    try {
      const r = await invokeFn<{ keywords: string[] }>("audit", {
        action: "suggest",
        businessId: activeBusinessId,
      });
      const fresh = r.keywords
        .map((k) => k.toLowerCase())
        .filter((k) => !p.keywords.some((x) => x.toLowerCase() === k));
      setIdeas(fresh.slice(0, 15));
      if (!fresh.length) toast("No new keyword ideas found");
    } catch (e) {
      toast(
        e instanceof Error ? e.message : "Could not get keyword ideas",
        "error",
      );
    } finally {
      setSuggesting(false);
    }
  };
  const addCity = () => {
    const c = cityDraft.trim();
    if (!c || p.cities.some((x) => x.toLowerCase() === c.toLowerCase()))
      return setCityDraft("");
    if (p.cities.length >= MAX_CITIES)
      return toast(`Up to ${MAX_CITIES} cities`);
    void save({ ...p, cities: [...p.cities, c] });
    setCityDraft("");
  };
  const geocode = async (query: string): Promise<GeoResult[]> => {
    try {
      const r = await invokeFn<{ results: GeoResult[] }>("audit", {
        action: "geocode",
        businessId: activeBusinessId,
        query,
        center: center ?? location,
      });
      return r.results;
    } catch (e) {
      toast(e instanceof Error ? e.message : "Search failed", "error");
      return [];
    }
  };
  const areaChanged =
    !!center &&
    (!p.area ||
      p.area.lat !== center.lat ||
      p.area.lng !== center.lng ||
      p.area.areaKm !== areaKm ||
      p.area.unit !== unit);

  // Setup score: our own settings that matter for results
  const checks = useMemo(
    () => [
      {
        label: "Google Business Profile connected",
        done: !!google?.connected && !google.needsLocation,
        to: "/integrations",
      },
      {
        label: "Google review link added",
        done: !!business.reviewLink,
        action: "details" as const,
      },
      {
        label: "Short review link set",
        done: !!business.shortCode,
        action: "details" as const,
      },
      {
        label: "At least 5 target keywords",
        done: p.keywords.length >= 5,
        action: "keywords" as const,
      },
      {
        label: "Important city added",
        done: p.cities.length > 0,
        action: "cities" as const,
      },
      { label: "Tracking area saved", done: !!p.area, action: "area" as const },
      {
        label: "Local Octo trained with notes",
        done: p.notes.trim().length >= 40,
        action: "notes" as const,
      },
      {
        label: "Logo uploaded for posts and videos",
        done: logo,
        to: "/automation/posting",
      },
      {
        label: "At least 10 photos uploaded",
        done: photoCount >= 10,
        to: "/automation/images",
      },
      { label: "Ranking audit run", done: !!audit, to: "/audit" },
    ],
    [
      google,
      business.reviewLink,
      business.shortCode,
      p,
      logo,
      photoCount,
      audit,
    ],
  );
  const setupScore =
    Math.round((checks.filter((c) => c.done).length / checks.length) * 1000) /
    10;

  const openDetails = () => {
    setDetails({
      name: business.name,
      address: business.address,
      reviewLink: business.reviewLink,
      mapsUrl: business.mapsUrl,
    });
    setDetailsOpen(true);
  };
  const fix = (c: (typeof checks)[number]) => {
    setSetupOpen(false);
    if ("to" in c && c.to) return navigate(c.to);
    if (c.action === "details") return openDetails();
    if (c.action === "keywords") return setKwOpen(true);
    if (c.action === "notes") {
      setNotesDraft(p.notes);
      return setNotesOpen(true);
    }
    document
      .getElementById(c.action === "cities" ? "biz-cities" : "biz-area")
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
  };
  const copy = (text: string, what: string) => {
    navigator.clipboard.writeText(text).then(
      () => toast(`${what} copied`),
      () => toast("Could not copy", "error"),
    );
  };

  if (mode !== "live")
    return (
      <Card className="p-8 text-center text-muted">
        The business page works once Supabase is connected.
      </Card>
    );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="overflow-hidden rounded-xl bg-brand-700 text-white">
        <div className="flex flex-wrap items-start gap-4 border-b border-white/15 p-4 sm:p-5">
          <span className="flex size-14 shrink-0 items-center justify-center rounded-lg bg-white">
            <MapPin className="size-8 text-brand-700" />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-semibold">{business.name}</h1>
            <p className="mt-0.5 text-sm text-white/85">
              {business.address || "No address added"}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Dropdown
              align="right"
              trigger={() => (
                <button className="inline-flex h-10 items-center gap-2 rounded-lg bg-white/15 px-4 text-sm font-medium hover:bg-white/25">
                  <Link2 className="size-4" /> Get Links{" "}
                  <ChevronDown className="size-4" />
                </button>
              )}
            >
              {(close) => (
                <>
                  {(
                    [
                      ["Google review link", business.reviewLink],
                      ["Google Maps link", business.mapsUrl],
                      ["Website", business.website],
                    ] as const
                  ).map(([label, url]) => (
                    <MenuItem
                      key={label}
                      onClick={() => {
                        close();
                        if (url) copy(url, label);
                        else openDetails();
                      }}
                    >
                      <Copy className="size-4 text-muted" />
                      <span className="flex-1">{label}</span>
                      {!url && <span className="text-xs text-muted">Add</span>}
                    </MenuItem>
                  ))}
                </>
              )}
            </Dropdown>
            <button
              onClick={openDetails}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-white/15 px-4 text-sm font-medium hover:bg-white/25"
            >
              <Settings className="size-4" /> Settings
            </button>
            <Link
              to="/automation/posting"
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-white/15 px-4 text-sm font-medium hover:bg-white/25"
            >
              <SquarePlus className="size-4" /> Create Post
            </Link>
          </div>
        </div>
        <div className="flex items-center gap-3 px-5 py-4 text-sm">
          {business.googleRating != null ? (
            <>
              <Stars rating={business.googleRating} size={18} color="#fbbf24" />
              <span className="font-medium">
                {business.googleRating.toFixed(1)}/5
              </span>
              <span className="text-white/85">
                ({business.googleReviewCount ?? 0} reviews)
              </span>
            </>
          ) : (
            <span className="text-white/85">
              Connect Google to show the rating
            </span>
          )}
        </div>
      </div>

      {loadError && (
        <Card className="border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          {loadError}
        </Card>
      )}

      {!loaded ? (
        <div className="flex h-64 items-center justify-center">
          <Loader2 className="size-7 animate-spin text-brand-700" />
        </div>
      ) : (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-6">
            <div className="grid gap-6 md:grid-cols-2">
              <Card className="flex flex-col p-5">
                <p className="text-lg font-semibold text-ink">
                  Profile optimization
                </p>
                <p className="mt-1 text-muted">
                  Fully optimize your profile to rank higher
                </p>
                <div className="my-5">
                  <Gauge value={audit?.score ?? null} color="#9b30d9" />
                </div>
                {audit === null && (
                  <p className="-mt-2 mb-3 text-center text-sm text-muted">
                    Run an audit to get the score
                  </p>
                )}
                <Link
                  to="/audit"
                  className="mx-auto mt-auto inline-flex h-11 w-full max-w-72 items-center justify-center rounded-lg border border-brand-700 font-medium text-brand-800 hover:bg-brand-50"
                >
                  {audit ? "See Optimizations" : "Run an audit"}
                </Link>
              </Card>
              <Card className="flex flex-col p-5">
                <p className="text-lg font-semibold text-ink">Setup score</p>
                <p className="mt-1 text-muted">
                  This shows if your settings match best practices
                </p>
                <div className="my-5">
                  <Gauge value={setupScore} color="#d61fd6" />
                </div>
                <button
                  onClick={() => setSetupOpen(true)}
                  className="mx-auto mt-auto inline-flex h-11 w-full max-w-72 items-center justify-center rounded-lg border border-brand-700 font-medium text-brand-800 hover:bg-brand-50"
                >
                  Review Setup
                </button>
              </Card>
            </div>

            <Card className="flex flex-wrap items-center justify-between gap-4 p-5">
              <div className="max-w-2xl">
                <p className="text-lg font-semibold text-ink">
                  Train Local Octo
                </p>
                <p className="mt-1 text-muted">
                  Local Octo learns about your business from your Google profile
                  and reviews. Add notes or instructions here (what to
                  highlight, offers, things to avoid) and they're used in posts,
                  videos and the website.
                </p>
                {p.notes && (
                  <p className="mt-3 line-clamp-2 rounded-lg bg-canvas px-3 py-2 text-sm text-ink ring-1 ring-line">
                    {p.notes}
                  </p>
                )}
              </div>
              <Button
                size="lg"
                icon={p.notes ? PencilLine : Sparkles}
                onClick={() => {
                  setNotesDraft(p.notes);
                  setNotesOpen(true);
                }}
              >
                {p.notes ? "Edit notes" : "Train Local Octo"}
              </Button>
            </Card>

            <div id="biz-area">
              <Card className="p-5">
                <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-lg font-semibold text-ink">
                      Tracking area
                    </p>
                    <p className="mt-1 text-muted">
                      Local Octo will audit your ranking position in the area
                      selected below.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      value={SIZES_KM.includes(areaKm) ? areaKm : ""}
                      onChange={(e) => setAreaKm(Number(e.target.value))}
                      className="h-10 rounded-lg border border-line bg-white px-3 text-sm text-ink"
                      aria-label="Area size"
                    >
                      {!SIZES_KM.includes(areaKm) && (
                        <option value="">{sizeLabel(areaKm, unit)}</option>
                      )}
                      {SIZES_KM.map((km) => (
                        <option key={km} value={km}>
                          {sizeLabel(km, unit)}
                        </option>
                      ))}
                    </select>
                    <Button
                      disabled={!areaChanged || savingArea}
                      icon={savingArea ? Loader2 : Check}
                      onClick={async () => {
                        setSavingArea(true);
                        await save(
                          {
                            ...p,
                            area: {
                              lat: center!.lat,
                              lng: center!.lng,
                              areaKm,
                              unit,
                            },
                          },
                          "Tracking area saved",
                        );
                        setSavingArea(false);
                      }}
                    >
                      {p.area && !areaChanged ? "Saved" : "Save area"}
                    </Button>
                  </div>
                </div>
                {center ? (
                  <AreaPicker
                    center={center}
                    onCenter={setCenter}
                    areaKm={areaKm}
                    onArea={setAreaKm}
                    unit={unit}
                    onUnit={setUnit}
                    business={location}
                    onSearch={geocode}
                  />
                ) : (
                  <p className="text-sm text-muted">
                    The business location isn't known yet. Connect Google or add
                    the address in Settings.
                  </p>
                )}
                <p className="mt-3 text-sm text-muted">
                  New audits start from this area. Drag the map or search a
                  place to move it.
                </p>
              </Card>
            </div>
          </div>

          <div className="min-w-0 space-y-6">
            <Card className="p-5">
              <p className="text-lg font-semibold text-ink">Target keywords</p>
              <p className="mt-1 text-muted">
                We track your rank for these keywords and use them in posts,
                videos and the website.
              </p>
              <Button
                size="lg"
                className="mt-4 w-full"
                icon={Plus}
                onClick={() => setKwOpen(!kwOpen)}
              >
                Add Keywords
              </Button>
              {kwOpen && (
                <div className="mt-3 space-y-3 rounded-lg bg-canvas p-3 ring-1 ring-line">
                  <form
                    className="flex gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      addKeywords(kwDraft.split(","));
                      setKwDraft("");
                    }}
                  >
                    <input
                      value={kwDraft}
                      onChange={(e) => setKwDraft(e.target.value)}
                      placeholder="e.g. preschool near me"
                      className="h-10 min-w-0 flex-1 rounded-lg border border-line bg-white px-3 text-sm"
                    />
                    <Button type="submit" disabled={!kwDraft.trim()}>
                      Add
                    </Button>
                  </form>
                  <Button
                    variant="soft"
                    size="sm"
                    icon={suggesting ? Loader2 : Sparkles}
                    disabled={suggesting}
                    onClick={suggest}
                  >
                    Suggest keywords
                  </Button>
                  {ideas && ideas.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {ideas.map((k) => (
                        <button
                          key={k}
                          onClick={() => {
                            addKeywords([k]);
                            setIdeas(ideas.filter((x) => x !== k));
                          }}
                          className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-1 text-sm text-ink ring-1 ring-line hover:ring-brand-300"
                        >
                          <Plus className="size-3.5 text-brand-700" /> {k}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <div className="mt-4 flex min-h-12 flex-wrap gap-2 rounded-lg p-2 ring-1 ring-line">
                {p.keywords.length ? (
                  p.keywords.map((k) => (
                    <Chip
                      key={k}
                      text={k}
                      onRemove={() =>
                        save({
                          ...p,
                          keywords: p.keywords.filter((x) => x !== k),
                        })
                      }
                    />
                  ))
                ) : (
                  <span className="px-1 py-1 text-sm text-muted">
                    No keywords yet
                  </span>
                )}
              </div>
              <p className="mt-2 text-xs text-muted">
                {p.keywords.length}/{MAX_KEYWORDS} keywords
              </p>
            </Card>

            <div id="biz-cities">
              <Card className="p-5">
                <p className="text-lg font-semibold text-ink">
                  Important cities
                </p>
                <p className="mt-1 text-muted">
                  City names are added to keywords and AI writing to make them
                  stronger. We recommend no more than three cities.
                </p>
                <form
                  className="mt-4"
                  onSubmit={(e) => {
                    e.preventDefault();
                    addCity();
                  }}
                >
                  <input
                    value={cityDraft}
                    onChange={(e) => setCityDraft(e.target.value)}
                    placeholder="Add city and press Enter"
                    className="h-11 w-full rounded-lg border border-line bg-white px-3 text-sm"
                  />
                </form>
                <div className="mt-3 flex min-h-12 flex-wrap gap-2 rounded-lg p-2 ring-1 ring-line">
                  {p.cities.length ? (
                    p.cities.map((c) => (
                      <Chip
                        key={c}
                        text={c}
                        onRemove={() =>
                          save({
                            ...p,
                            cities: p.cities.filter((x) => x !== c),
                          })
                        }
                      />
                    ))
                  ) : (
                    <span className="px-1 py-1 text-sm text-muted">
                      No cities yet
                    </span>
                  )}
                </div>
              </Card>
            </div>
          </div>
        </div>
      )}

      {/* Review setup */}
      <Modal
        open={setupOpen}
        onClose={() => setSetupOpen(false)}
        title={`Setup score: ${setupScore}%`}
      >
        <ul className="divide-y divide-line">
          {checks.map((c) => (
            <li key={c.label} className="flex items-center gap-3 py-2.5">
              <span
                className={cn(
                  "flex size-6 shrink-0 items-center justify-center rounded-full",
                  c.done
                    ? "bg-emerald-100 text-emerald-700"
                    : "bg-red-50 text-red-600",
                )}
              >
                {c.done ? (
                  <Check className="size-4" />
                ) : (
                  <X className="size-4" />
                )}
              </span>
              <span className="flex-1 text-ink">{c.label}</span>
              {!c.done && (
                <Button size="sm" variant="soft" onClick={() => fix(c)}>
                  Fix
                </Button>
              )}
            </li>
          ))}
        </ul>
      </Modal>

      {/* Notes */}
      <Modal
        open={notesOpen}
        onClose={() => setNotesOpen(false)}
        title="Train Local Octo"
        footer={
          <>
            <Button variant="outline" onClick={() => setNotesOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={async () => {
                if (
                  await save(
                    { ...p, notes: notesDraft.trim().slice(0, 3000) },
                    "Notes saved",
                  )
                )
                  setNotesOpen(false);
              }}
            >
              Save
            </Button>
          </>
        }
      >
        <p className="mb-3 text-sm text-muted">
          Write anything the AI should know: what makes you different, programs
          or services to highlight, current offers, words to use or avoid.
        </p>
        <textarea
          value={notesDraft}
          onChange={(e) => setNotesDraft(e.target.value)}
          rows={9}
          maxLength={3000}
          placeholder="e.g. We follow the Waldorf method. Admissions for 2027 are open. Always mention our daycare till 7 PM. Don't mention fees."
          className="w-full rounded-lg border border-line p-3 text-sm"
        />
        <p className="mt-1 text-right text-xs text-muted">
          {notesDraft.length}/3000
        </p>
      </Modal>

      {/* Business details */}
      <Modal
        open={detailsOpen}
        onClose={() => setDetailsOpen(false)}
        title="Business settings"
        footer={
          <>
            <Button variant="outline" onClick={() => setDetailsOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!businessDetailsValid(details)}
              onClick={async () => {
                await updateSettings("business", {
                  name: details.name.trim(),
                  address: details.address.trim(),
                  reviewLink: details.reviewLink.trim(),
                  mapsUrl: details.mapsUrl.trim(),
                });
                setDetailsOpen(false);
                toast("Business details saved");
              }}
            >
              Save
            </Button>
          </>
        }
      >
        <BusinessDetailsForm value={details} onChange={setDetails} />
        <ShortLinkField />
      </Modal>
    </div>
  );
}
