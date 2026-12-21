const REGIONS = [
  { name: "Africa", countries: [
    "Algeria", "Angola", "Benin", "Botswana", "Burkina Faso", "Burundi", "Cameroon",
    "Cape Verde", "Central African Republic", "Chad", "Comoros", "Congo - Brazzaville",
    "Congo - Kinshasa", "Côte d’Ivoire", "Djibouti", "Egypt", "Equatorial Guinea",
    "Eritrea", "Eswatini", "Ethiopia", "Gabon", "Gambia", "Ghana", "Guinea",
    "Guinea-Bissau", "Kenya", "Lesotho", "Liberia", "Libya", "Madagascar", "Malawi",
    "Mali", "Mauritania", "Mauritius", "Mayotte", "Morocco", "Mozambique", "Namibia",
    "Niger", "Nigeria", "Réunion", "Rwanda", "São Tomé & Príncipe", "Senegal",
    "Seychelles", "Sierra Leone", "Somalia", "South Africa", "South Sudan", "St. Helena",
    "Sudan", "Tanzania", "Togo", "Tunisia", "Uganda", "Western Sahara", "Zambia", "Zimbabwe"
  ] },
  { name: "South America", countries: [
    "Argentina", "Bolivia", "Brazil", "Chile", "Colombia", "Ecuador", "Falkland Islands",
    "French Guiana", "Guyana", "Paraguay", "Peru", "Suriname", "Uruguay", "Venezuela"
  ] },
  { name: "Asia", countries: [
    "Afghanistan", "Bangladesh", "Bhutan", "British Indian Ocean Territory", "Brunei", "Cambodia",
    "China", "Hong Kong SAR China", "India", "Indonesia", "Japan", "Kazakhstan", "Kyrgyzstan",
    "Laos", "Macao SAR China", "Malaysia", "Maldives", "Mongolia", "Myanmar (Burma)", "Nepal",
    "North Korea", "Pakistan", "Philippines", "Singapore", "South Korea", "Sri Lanka", "Taiwan",
    "Tajikistan", "Thailand", "Timor-Leste", "Turkmenistan", "Uzbekistan", "Vietnam"
  ] },
  { name: "Middle East", countries: [
    "Armenia", "Azerbaijan", "Bahrain", "Georgia", "Iran", "Iraq",
    "Israel", "Jordan", "Kuwait", "Lebanon", "Oman", "Palestinian Territories", "Qatar",
    "Saudi Arabia", "Syria", "Türkiye", "United Arab Emirates", "Yemen"
  ] },
  { name: "Europe", countries: [
    "Åland Islands", "Albania", "Andorra", "Austria", "Belarus", "Belgium",
    "Bosnia & Herzegovina", "Bulgaria", "Croatia", "Cyprus", "Czechia", "Denmark",
    "Estonia", "Faroe Islands", "Finland", "France", "Germany", "Gibraltar", "Greece",
    "Guernsey", "Hungary", "Iceland", "Ireland", "Isle of Man", "Italy", "Jersey",
    "Latvia", "Liechtenstein", "Lithuania", "Luxembourg", "Malta", "Moldova", "Monaco",
    "Montenegro", "Netherlands", "North Macedonia", "Norway", "Poland", "Portugal",
    "Romania", "Russia", "San Marino", "Serbia", "Slovakia", "Slovenia", "Spain",
    "Svalbard & Jan Mayen", "Sweden", "Switzerland", "Ukraine", "United Kingdom", "Vatican City"
  ] },
  { name: "North America & Caribbean", countries: [
    "Anguilla", "Antigua & Barbuda", "Aruba", "Bahamas", "Barbados", "Belize", "Bermuda",
    "British Virgin Islands", "Canada", "Caribbean Netherlands", "Cayman Islands", "Costa Rica",
    "Cuba", "Curaçao", "Dominica", "Dominican Republic", "El Salvador", "Greenland", "Grenada",
    "Guadeloupe", "Guatemala", "Haiti", "Honduras", "Jamaica", "Martinique", "Mexico",
    "Montserrat", "Nicaragua", "Panama", "Puerto Rico", "Sint Maarten", "St. Barthélemy",
    "St. Kitts & Nevis", "St. Lucia", "St. Martin", "St. Pierre & Miquelon",
    "St. Vincent & Grenadines", "Trinidad & Tobago", "Turks & Caicos Islands",
    "U.S. Virgin Islands", "United States"
  ] },
  { name: "Oceania", countries: [
    "American Samoa", "Australia", "Christmas Island", "Cocos (Keeling) Islands", "Cook Islands",
    "Fiji", "French Polynesia", "Guam", "Heard & McDonald Islands", "Kiribati", "Marshall Islands",
    "Micronesia", "Nauru", "New Caledonia", "New Zealand", "Niue", "Norfolk Island",
    "Northern Mariana Islands", "Palau", "Papua New Guinea", "Pitcairn Islands", "Samoa",
    "Solomon Islands", "Tokelau", "Tonga", "Tuvalu", "U.S. Outlying Islands", "Vanuatu",
    "Wallis & Futuna"
  ] },
  { name: "Antarctica & remote islands", countries: [
    "Antarctica", "Bouvet Island", "French Southern Territories", "South Georgia & South Sandwich Islands"
  ] }
];

const QUICK_PICKS = [
  "India", "China", "Pakistan", "Bangladesh", "Nigeria",
  "Russia", "Indonesia", "Philippines", "Türkiye", "Iran"
];

// Additional region names X reports or earlier versions saved in settings.picks.
const LEGACY_REGION_COUNTRIES = {
  "East Asia & Pacific": [
    "American Samoa", "Australia", "Brunei", "Cambodia", "China", "Christmas Island",
    "Cocos (Keeling) Islands", "Cook Islands", "Fiji", "French Polynesia", "Guam",
    "Heard & McDonald Islands", "Hong Kong SAR China", "Indonesia", "Japan", "Kiribati",
    "Laos", "Macao SAR China", "Malaysia", "Marshall Islands", "Micronesia", "Mongolia",
    "Myanmar (Burma)", "Nauru", "New Caledonia", "New Zealand", "Niue", "Norfolk Island",
    "North Korea", "Northern Mariana Islands", "Palau", "Papua New Guinea", "Philippines",
    "Pitcairn Islands", "Samoa", "Singapore", "Solomon Islands", "South Korea", "Taiwan",
    "Thailand", "Timor-Leste", "Tokelau", "Tonga", "Tuvalu", "U.S. Outlying Islands",
    "Vanuatu", "Vietnam", "Wallis & Futuna"
  ],
  "Latin America & Caribbean": [
    "Anguilla", "Antigua & Barbuda", "Argentina", "Aruba", "Bahamas", "Barbados", "Belize",
    "Bolivia", "Brazil", "British Virgin Islands", "Caribbean Netherlands", "Cayman Islands",
    "Chile", "Colombia", "Costa Rica", "Cuba", "Curaçao", "Dominica", "Dominican Republic",
    "Ecuador", "El Salvador", "Falkland Islands", "French Guiana", "Grenada", "Guadeloupe",
    "Guatemala", "Guyana", "Haiti", "Honduras", "Jamaica", "Martinique", "Mexico",
    "Montserrat", "Nicaragua", "Panama", "Paraguay", "Peru", "Puerto Rico", "Sint Maarten",
    "St. Barthélemy", "St. Kitts & Nevis", "St. Lucia", "St. Martin",
    "St. Vincent & Grenadines", "Suriname", "Trinidad & Tobago", "Turks & Caicos Islands",
    "U.S. Virgin Islands", "Uruguay", "Venezuela"
  ],
  "North America": [
    "Bermuda", "Canada", "Greenland", "St. Pierre & Miquelon", "United States"
  ],
  "South Asia": [
    "Afghanistan", "Bangladesh", "Bhutan", "British Indian Ocean Territory", "India", "Maldives",
    "Nepal", "Pakistan", "Sri Lanka"
  ],
  "Central Asia": ["Kazakhstan", "Kyrgyzstan", "Tajikistan", "Turkmenistan", "Uzbekistan"],
  "West Asia": [
    "Armenia", "Azerbaijan", "Bahrain", "Georgia", "Iran", "Iraq",
    "Israel", "Jordan", "Kuwait", "Lebanon", "Oman", "Palestinian Territories", "Qatar",
    "Saudi Arabia", "Syria", "Türkiye", "United Arab Emirates", "Yemen"
  ],
  "Western Asia": [
    "Armenia", "Azerbaijan", "Bahrain", "Georgia", "Iran", "Iraq",
    "Israel", "Jordan", "Kuwait", "Lebanon", "Oman", "Palestinian Territories", "Qatar",
    "Saudi Arabia", "Syria", "Türkiye", "United Arab Emirates", "Yemen"
  ],
  "East Asia": [
    "China", "Hong Kong SAR China", "Japan", "Macao SAR China", "Mongolia",
    "North Korea", "South Korea", "Taiwan"
  ],
  "Southeast Asia": [
    "Brunei", "Cambodia", "Indonesia", "Laos", "Malaysia", "Myanmar (Burma)",
    "Philippines", "Singapore", "Thailand", "Timor-Leste", "Vietnam"
  ],
  "North Africa": ["Algeria", "Egypt", "Libya", "Morocco", "Sudan", "Tunisia", "Western Sahara"],
  "Central America": ["Belize", "Costa Rica", "El Salvador", "Guatemala", "Honduras", "Mexico", "Nicaragua", "Panama"],
  "Caribbean": [
    "Anguilla", "Antigua & Barbuda", "Aruba", "Bahamas", "Barbados", "British Virgin Islands",
    "Caribbean Netherlands", "Cayman Islands", "Cuba", "Curaçao", "Dominica", "Dominican Republic",
    "Grenada", "Guadeloupe", "Haiti", "Jamaica", "Martinique", "Montserrat", "Puerto Rico",
    "Sint Maarten", "St. Barthélemy", "St. Kitts & Nevis", "St. Lucia", "St. Martin",
    "St. Vincent & Grenadines", "Trinidad & Tobago", "Turks & Caicos Islands", "U.S. Virgin Islands"
  ]
};

const REGION_COUNTRIES = {
  ...Object.fromEntries(REGIONS.map(region => [region.name, region.countries])),
  ...LEGACY_REGION_COUNTRIES
};

const COUNTRIES = [
  ...new Set(REGIONS.flatMap(region => region.countries))
].sort((a, b) => a.localeCompare(b));

const COUNTRY_SET = new Set(COUNTRIES);

function foldPlace(name) {
  return name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

const PLACE_NAMES = new Map(Object.keys(REGION_COUNTRIES).concat(COUNTRIES).map(name => [foldPlace(name), name]));

function expandPicks(picks) {
  const expanded = new Set();
  if (!Array.isArray(picks)) return expanded;
  for (const pick of picks) {
    if (typeof pick !== "string") continue;
    if (COUNTRY_SET.has(pick)) {
      expanded.add(pick);
      continue;
    }
    const canonical = PLACE_NAMES.get(foldPlace(pick));
    if (!canonical) continue;
    const members = REGION_COUNTRIES[canonical];
    if (members) {
      for (const country of members) expanded.add(country);
    } else {
      expanded.add(canonical);
    }
  }
  return expanded;
}

function normalizePicks(picks) {
  const expanded = expandPicks(picks);
  return COUNTRIES.filter(country => expanded.has(country));
}

function matchesPlace(location, picks) {
  const name = location && PLACE_NAMES.get(foldPlace(location));
  if (!name || !Array.isArray(picks) || !picks.length) return false;
  const pickedCountries = expandPicks(picks);
  const members = REGION_COUNTRIES[name];
  if (members) return members.every(country => pickedCountries.has(country));
  return pickedCountries.has(name);
}
