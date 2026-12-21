const REGION_COUNTRIES = {
  "Africa": [
    "Algeria", "Angola", "Benin", "Botswana", "Burkina Faso", "Burundi", "Cameroon",
    "Cape Verde", "Central African Republic", "Chad", "Comoros", "Congo - Brazzaville",
    "Congo - Kinshasa", "Côte d’Ivoire", "Djibouti", "Egypt", "Equatorial Guinea",
    "Eritrea", "Eswatini", "Ethiopia", "Gabon", "Gambia", "Ghana", "Guinea",
    "Guinea-Bissau", "Kenya", "Lesotho", "Liberia", "Libya", "Madagascar", "Malawi",
    "Mali", "Mauritania", "Mauritius", "Mayotte", "Morocco", "Mozambique", "Namibia",
    "Niger", "Nigeria", "Réunion", "Rwanda", "São Tomé & Príncipe", "Senegal",
    "Seychelles", "Sierra Leone", "Somalia", "South Africa", "South Sudan", "St. Helena",
    "Sudan", "Tanzania", "Togo", "Tunisia", "Uganda", "Western Sahara", "Zambia", "Zimbabwe"
  ],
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
  "Europe": [
    "Åland Islands", "Albania", "Andorra", "Austria", "Belarus", "Belgium",
    "Bosnia & Herzegovina", "Bulgaria", "Croatia", "Cyprus", "Czechia", "Denmark",
    "Estonia", "Faroe Islands", "Finland", "France", "Germany", "Gibraltar", "Greece",
    "Guernsey", "Hungary", "Iceland", "Ireland", "Isle of Man", "Italy", "Jersey",
    "Latvia", "Liechtenstein", "Lithuania", "Luxembourg", "Malta", "Moldova", "Monaco",
    "Montenegro", "Netherlands", "North Macedonia", "Norway", "Poland", "Portugal",
    "Romania", "Russia", "San Marino", "Serbia", "Slovakia", "Slovenia", "Spain",
    "Svalbard & Jan Mayen", "Sweden", "Switzerland", "Ukraine", "United Kingdom", "Vatican City"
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
  "Middle East": [
    "Armenia", "Azerbaijan", "Bahrain", "Georgia", "Iran", "Iraq",
    "Israel", "Jordan", "Kuwait", "Lebanon", "Oman", "Palestinian Territories", "Qatar",
    "Saudi Arabia", "Syria", "Türkiye", "United Arab Emirates", "Yemen"
  ],
  "North America": [
    "Bermuda", "Canada", "Greenland", "St. Pierre & Miquelon", "United States"
  ],
  "South Asia": [
    "Afghanistan", "Bangladesh", "Bhutan", "British Indian Ocean Territory", "India", "Maldives",
    "Nepal", "Pakistan", "Sri Lanka"
  ],
  "Central Asia": ["Kazakhstan", "Kyrgyzstan", "Tajikistan", "Turkmenistan", "Uzbekistan"]
};

const COUNTRIES = [
  ...new Set([
    ...Object.values(REGION_COUNTRIES).flat(),
    "Antarctica", "Bouvet Island", "French Southern Territories", "South Georgia & South Sandwich Islands"
  ])
].sort((a, b) => a.localeCompare(b));

function foldPlace(name) {
  return name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

const PLACE_NAMES = new Map(Object.keys(REGION_COUNTRIES).concat(COUNTRIES).map(name => [foldPlace(name), name]));

function matchesPlace(location, picks) {
  const name = location && PLACE_NAMES.get(foldPlace(location));
  return Boolean(name && picks.some(pick => pick === name || REGION_COUNTRIES[pick]?.includes(name)));
}
