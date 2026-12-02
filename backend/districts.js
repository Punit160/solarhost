export const DISTRICTS = [
  "Araria",
  "Arwal",
  "Aurangabad",
  "Banka",
  "Begusarai",
  "BHAGALPUR",
  "Bhojpur",
  "BUXAR",
  "Darbhanga",
  "East Champaran",
  "GAYA",
  "Gopalganj",
  "JAMUI",
  "Jehanabad",
  "KAIMUR",
  "Katihar",
  "KHAGARIA",
  "Kishanganj",
  "Lakhisarai",
  "Madhepura",
  "Madhubani",
  "Munger",
  "Muzaffarpur",
  "Nalanda",
  "Nawada",
  "Patna",
  "Purnia",
  "Rohtas",
  "Saharsa",
  "Samastipur",
  "Saran",
  "Sheikhpura",
  "Sheohar",
  "Sitamarhi",
  "Siwan",
  "Supaul",
  "Vaishali",
  "West Champaran",
];

const DISTRICT_ALIASES = {
  purnea: "Purnia",
  "kaimur (bhabhua)": "KAIMUR",
};

export function canonicalDistrict(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const alias = DISTRICT_ALIASES[raw.toLowerCase()];
  if (alias) return alias;
  const direct = DISTRICTS.find((district) => district.toLowerCase() === raw.toLowerCase());
  if (direct) return direct;
  const stripped = raw.replace(/\s*\([^)]*\)\s*/g, " ").replace(/\s+/g, " ").trim();
  return DISTRICTS.find((district) => district.toLowerCase() === stripped.toLowerCase()) || "";
}
