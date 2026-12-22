// Demo catalogue for "Medhavi Diagnostics", a fictional home sample-collection lab in Gurugram and South Delhi.
// Prices are in Indian rupees and modelled on typical 2026 home-collection price lists.

const TESTS = [
  { code: 'CBC', name: 'Complete Blood Count', price: 350, fastingHours: 0, reportHours: 12, aliases: ['cbc', 'blood count', 'haemoglobin', 'hemoglobin', 'platelet', 'platelets'] },
  { code: 'FBS', name: 'Fasting Blood Sugar', price: 120, fastingHours: 10, reportHours: 12, aliases: ['fasting sugar', 'blood sugar', 'sugar test', 'glucose', 'fbs'] },
  { code: 'HBA1C', name: 'HbA1c (3-month average sugar)', price: 450, fastingHours: 0, reportHours: 24, aliases: ['hba1c', 'a1c', 'average sugar', 'three month sugar', '3 month sugar', 'glycated'] },
  { code: 'LIPID', name: 'Lipid Profile', price: 600, fastingHours: 12, reportHours: 24, aliases: ['lipid', 'cholesterol', 'triglyceride', 'triglycerides', 'ldl', 'hdl'] },
  { code: 'THYROID', name: 'Thyroid Profile (T3, T4, TSH)', price: 550, fastingHours: 0, reportHours: 24, aliases: ['thyroid', 'tsh', 't3', 't4'] },
  { code: 'LFT', name: 'Liver Function Test', price: 700, fastingHours: 0, reportHours: 24, aliases: ['liver', 'lft', 'sgpt', 'sgot', 'bilirubin'] },
  { code: 'KFT', name: 'Kidney Function Test', price: 650, fastingHours: 0, reportHours: 24, aliases: ['kidney', 'kft', 'rft', 'creatinine', 'urea', 'uric acid'] },
  { code: 'VITD', name: 'Vitamin D (25-OH)', price: 1200, fastingHours: 0, reportHours: 48, aliases: ['vitamin d', 'vit d', 'vitamin d3', 'd3'] },
  { code: 'VITB12', name: 'Vitamin B12', price: 900, fastingHours: 0, reportHours: 48, aliases: ['vitamin b12', 'b12', 'vit b12'] },
  {
    code: 'PKG_DIABETES', name: 'Diabetes Care Package', price: 1499, fastingHours: 12, reportHours: 24, package: true,
    includes: ['FBS', 'HBA1C', 'LIPID', 'KFT'], aliases: ['diabetes', 'diabetic', 'sugar package', 'diabetes package'],
  },
  {
    code: 'PKG_SENIOR', name: 'Senior Citizen Full Body Checkup', price: 2999, fastingHours: 12, reportHours: 48, package: true,
    includes: ['CBC', 'FBS', 'HBA1C', 'LIPID', 'THYROID', 'LFT', 'KFT', 'VITD', 'VITB12'],
    aliases: ['full body', 'full-body', 'senior', 'complete checkup', 'full checkup', 'health checkup', 'annual checkup'],
  },
];

// Pincodes served by our phlebotomist teams.
const PINCODES = {
  122001: 'Gurugram', 122002: 'Gurugram', 122003: 'Gurugram', 122009: 'Gurugram', 122011: 'Gurugram',
  122017: 'Gurugram', 122018: 'Gurugram',
  110017: 'New Delhi', 110019: 'New Delhi', 110024: 'New Delhi', 110048: 'New Delhi', 110049: 'New Delhi',
};

// Collection windows (start time, one hour long). Fasting samples are only collected in the morning.
const SLOTS = ['06:30', '07:30', '08:30', '09:30', '10:30', '16:00', '17:00', '18:00'];
const LAST_FASTING_SLOT = '09:30';
const SUNDAY_SLOTS = ['07:30', '08:30', '09:30', '10:30'];
const SLOT_CAPACITY = 3; // phlebotomists per slot per pincode
const MIN_LEAD_MINUTES = 90; // a visit can't be booked less than 90 minutes ahead
const BOOKING_WINDOW_DAYS = 7; // today plus the next 6 days

const HOME_COLLECTION_FEE = 100;
const FREE_COLLECTION_ABOVE = 999;
const SENIOR_AGE = 60;
const SENIOR_DISCOUNT = 0.10;

module.exports = {
  TESTS, PINCODES, SLOTS, LAST_FASTING_SLOT, SUNDAY_SLOTS, SLOT_CAPACITY, MIN_LEAD_MINUTES, BOOKING_WINDOW_DAYS,
  HOME_COLLECTION_FEE, FREE_COLLECTION_ABOVE, SENIOR_AGE, SENIOR_DISCOUNT,
};
