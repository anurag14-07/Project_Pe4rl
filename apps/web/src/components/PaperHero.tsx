import Link from "next/link";

function ArrowIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" className="paper-icon">
      <path
        d="M5 12h13M13 6l6 6-6 6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Hand-sketched nautical front cover. All artwork is decorative inline SVG;
 * the headline and calls to action are real HTML so the hero works without
 * JavaScript and stays readable to assistive technology.
 */
export function PaperHero() {
  return (
    <section className="paper-cover" aria-labelledby="paper-cover-title">
      <span className="paper-folio" aria-hidden="true">
        folio 01 · ink &amp; code
      </span>

      <svg
        viewBox="0 0 220 120"
        fill="none"
        aria-hidden="true"
        focusable="false"
        className="paper-gulls"
      >
        <path
          d="M 18 76 C 28 66, 38 66, 46 74 C 54 64, 66 63, 76 70"
          stroke="#27272A"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M 76 34 C 86 24, 96 24, 102 32 C 110 22, 120 20, 128 26"
          stroke="#27272A"
          strokeWidth="1.25"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M 118 54 C 128 45, 138 45, 145 53 C 154 43, 165 42, 174 48"
          stroke="#27272A"
          strokeWidth="1.25"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M 72 90 C 80 83, 88 83, 94 89 C 101 82, 109 81, 116 86"
          stroke="#52525B"
          strokeWidth="1.15"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M 178 72 C 184 67, 190 67, 194 72 C 199 67, 205 66, 210 70"
          stroke="#52525B"
          strokeWidth="1.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>

      <svg
        viewBox="0 0 300 300"
        fill="none"
        aria-hidden="true"
        focusable="false"
        className="paper-compass"
      >
        <defs>
          <pattern
            id="paper-compass-hatch"
            width="5"
            height="5"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <line x1="0" y1="0" x2="0" y2="5" stroke="#3F3F46" strokeWidth="1.1" />
          </pattern>
        </defs>

        <g stroke="#52525B" strokeWidth="1.1" opacity="0.8">
          <circle cx="268" cy="28" r="6" />
          <line x1="254" y1="28" x2="282" y2="28" />
          <line x1="268" y1="14" x2="268" y2="42" />
          <line x1="18" y1="26" x2="108" y2="26" />
          <line x1="18" y1="22" x2="18" y2="30" />
          <line x1="42" y1="22" x2="42" y2="30" />
          <line x1="66" y1="20" x2="66" y2="32" />
          <line x1="88" y1="22" x2="88" y2="30" />
          <line x1="108" y1="22" x2="108" y2="30" />
        </g>

        <g className="paper-compass-ring">
          <circle
            cx="150"
            cy="150"
            r="118"
            stroke="#71717A"
            strokeWidth="1.1"
            strokeDasharray="4 6"
          />
          <circle cx="150" cy="54" r="2.4" fill="#B48A3E" />
          <circle cx="246" cy="150" r="2.4" fill="#B48A3E" />
          <circle cx="150" cy="246" r="2.4" fill="#B48A3E" />
          <circle cx="54" cy="150" r="2.4" fill="#B48A3E" />
          <circle cx="218" cy="82" r="2" fill="#B48A3E" />
          <circle cx="218" cy="218" r="2" fill="#B48A3E" />
          <circle cx="82" cy="218" r="2" fill="#B48A3E" />
          <circle cx="82" cy="82" r="2" fill="#B48A3E" />
          <path
            d="M 206 52 A 112 112 0 0 1 248 96"
            stroke="#B48A3E"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <path
            d="M 209 47 L 204 53 L 211 56"
            stroke="#B48A3E"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M 244 89 L 249 97 L 252 89"
            stroke="#B48A3E"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M 196 250 A 112 112 0 0 0 250 196"
            stroke="#B48A3E"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <path
            d="M 245 201 L 250 194 L 254 202"
            stroke="#B48A3E"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>

        <circle cx="150" cy="150" r="88" stroke="#18181B" strokeWidth="1.6" />
        <circle cx="150" cy="150" r="80" stroke="#3F3F46" strokeWidth="1.1" />
        <circle cx="150" cy="150" r="64" stroke="#B48A3E" strokeWidth="1.15" />
        <circle cx="150" cy="150" r="46" stroke="#52525B" strokeWidth="1" />

        <line x1="76" y1="76" x2="224" y2="224" stroke="#71717A" strokeWidth="1" />
        <line x1="224" y1="76" x2="76" y2="224" stroke="#71717A" strokeWidth="1" />

        <g fontFamily="Georgia, serif" fill="#18181B" textAnchor="middle">
          <text x="150" y="42" fontSize="16" fontWeight="600">
            N
          </text>
          <text x="150" y="271" fontSize="16" fontWeight="600">
            S
          </text>
          <text x="264" y="155" fontSize="16" fontWeight="600">
            E
          </text>
          <text x="36" y="155" fontSize="16" fontWeight="600">
            W
          </text>
        </g>
        <g
          fontFamily="system-ui, sans-serif"
          fill="#3F3F46"
          fontSize="8.5"
          fontWeight="600"
          textAnchor="middle"
        >
          <text x="104" y="106" transform="rotate(-45 104 106)">
            NW
          </text>
          <text x="196" y="106" transform="rotate(45 196 106)">
            NE
          </text>
          <text x="196" y="199" transform="rotate(-45 196 199)">
            SE
          </text>
          <text x="104" y="199" transform="rotate(45 104 199)">
            SW
          </text>
        </g>

        <g className="paper-compass-needle">
          <polygon
            points="150,150 144,144 106,106"
            fill="url(#paper-compass-hatch)"
            stroke="#18181B"
            strokeWidth="1.1"
            strokeLinejoin="round"
          />
          <polygon
            points="150,150 156,144 106,106"
            fill="#FFFFFF"
            stroke="#18181B"
            strokeWidth="1.1"
            strokeLinejoin="round"
          />
          <polygon
            points="150,150 156,144 194,106"
            fill="url(#paper-compass-hatch)"
            stroke="#18181B"
            strokeWidth="1.1"
            strokeLinejoin="round"
          />
          <polygon
            points="150,150 156,156 194,106"
            fill="#FFFFFF"
            stroke="#18181B"
            strokeWidth="1.1"
            strokeLinejoin="round"
          />
          <polygon
            points="150,150 156,156 194,194"
            fill="url(#paper-compass-hatch)"
            stroke="#18181B"
            strokeWidth="1.1"
            strokeLinejoin="round"
          />
          <polygon
            points="150,150 144,156 194,194"
            fill="#FFFFFF"
            stroke="#18181B"
            strokeWidth="1.1"
            strokeLinejoin="round"
          />
          <polygon
            points="150,150 144,156 106,194"
            fill="url(#paper-compass-hatch)"
            stroke="#18181B"
            strokeWidth="1.1"
            strokeLinejoin="round"
          />
          <polygon
            points="150,150 144,144 106,194"
            fill="#FFFFFF"
            stroke="#18181B"
            strokeWidth="1.1"
            strokeLinejoin="round"
          />

          <polygon
            points="150,150 141,141 150,56"
            fill="#FFFFFF"
            stroke="#18181B"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <polygon
            points="150,150 159,141 150,56"
            fill="url(#paper-compass-hatch)"
            stroke="#18181B"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <polygon
            points="150,150 159,141 244,150"
            fill="#FFFFFF"
            stroke="#18181B"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <polygon
            points="150,150 159,159 244,150"
            fill="url(#paper-compass-hatch)"
            stroke="#18181B"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <polygon
            points="150,150 159,159 150,244"
            fill="#FFFFFF"
            stroke="#18181B"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <polygon
            points="150,150 141,159 150,244"
            fill="url(#paper-compass-hatch)"
            stroke="#18181B"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <polygon
            points="150,150 141,159 56,150"
            fill="#FFFFFF"
            stroke="#18181B"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <polygon
            points="150,150 141,141 56,150"
            fill="url(#paper-compass-hatch)"
            stroke="#18181B"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />

          <circle cx="150" cy="150" r="11" fill="#FFFFFF" stroke="#18181B" strokeWidth="1.4" />
          <circle cx="150" cy="150" r="7.5" fill="none" stroke="#B48A3E" strokeWidth="2.1" />
          <circle cx="150" cy="150" r="4" fill="#FFFFFF" stroke="#18181B" strokeWidth="1.2" />
        </g>
      </svg>

      <div className="paper-cover-inner">
        <svg
          viewBox="0 0 96 96"
          fill="none"
          aria-hidden="true"
          focusable="false"
          className="paper-sun"
        >
          <circle cx="48" cy="48" r="16" stroke="#27272A" strokeWidth="1.5" fill="#FFFFFF" />
          <circle
            cx="48"
            cy="48"
            r="14"
            stroke="#52525B"
            strokeWidth="0.7"
            strokeDasharray="18 6"
          />
          <g className="paper-sun-rays" stroke="#27272A" strokeWidth="1.25" strokeLinecap="round">
            <line x1="48" y1="12" x2="48" y2="25" />
            <line x1="48" y1="71" x2="48" y2="84" />
            <line x1="12" y1="48" x2="25" y2="48" />
            <line x1="71" y1="48" x2="84" y2="48" />
            <line x1="22.5" y1="22.5" x2="31.5" y2="31.5" />
            <line x1="64.5" y1="64.5" x2="73.5" y2="73.5" />
            <line x1="73.5" y1="22.5" x2="64.5" y2="31.5" />
            <line x1="31.5" y1="64.5" x2="22.5" y2="73.5" />
            <line x1="34" y1="17" x2="38" y2="26" strokeWidth="1" />
            <line x1="62" y1="17" x2="58" y2="26" strokeWidth="1" />
            <line x1="34" y1="79" x2="38" y2="70" strokeWidth="1" />
            <line x1="62" y1="79" x2="58" y2="70" strokeWidth="1" />
            <line x1="17" y1="34" x2="26" y2="38" strokeWidth="1" />
            <line x1="79" y1="34" x2="70" y2="38" strokeWidth="1" />
            <line x1="17" y1="62" x2="26" y2="58" strokeWidth="1" />
            <line x1="79" y1="62" x2="70" y2="58" strokeWidth="1" />
          </g>
        </svg>

        <h1 id="paper-cover-title" className="paper-cover-title">
          <span className="paper-cover-title-strong">Stop Searching</span>
          <span className="paper-cover-title-script">
            Start{" "}
            <span className="paper-cover-underline">
              Building
              <svg viewBox="0 0 210 18" fill="none" aria-hidden="true" focusable="false">
                <path
                  d="M 4 12 C 64 5, 138 4, 206 10"
                  stroke="#B48A3E"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                />
              </svg>
            </span>
          </span>
        </h1>

        <p className="paper-cover-lede">
          Chart your open-source voyage — discover hand-reviewed repositories, claim a real issue,
          and ship your next pull request.
        </p>

        <div className="paper-cover-actions">
          <Link className="paper-btn paper-btn-primary" href="/repos">
            <span>Explore repositories</span>
            <ArrowIcon />
          </Link>
          <Link className="paper-btn paper-btn-secondary" href="/issues">
            Browse issues
          </Link>
        </div>
      </div>

      <svg
        viewBox="0 0 1440 210"
        fill="none"
        preserveAspectRatio="xMidYMax slice"
        aria-hidden="true"
        focusable="false"
        className="paper-horizon"
      >
        <path
          d="M 0 156 Q 110 146 220 156 T 440 156 T 660 154 T 880 158 T 1100 154 T 1320 156 T 1440 154"
          stroke="#71717A"
          strokeWidth="1.15"
          strokeLinecap="round"
        />
        <path
          d="M 40 170 Q 170 160 300 170 T 560 170 T 820 168 T 1080 172 T 1340 168"
          stroke="#A1A1AA"
          strokeWidth="1"
          strokeLinecap="round"
        />

        <g className="paper-sailboat">
          <line
            x1="216"
            y1="30"
            x2="216"
            y2="148"
            stroke="#18181B"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <path
            d="M 216 32 L 196 37 L 216 42"
            fill="#FFFFFF"
            stroke="#18181B"
            strokeWidth="1.2"
            strokeLinejoin="round"
          />
          <path
            d="M 214 44 C 194 74, 174 108, 164 136 L 214 136 Z"
            fill="#FFFFFF"
            stroke="#18181B"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          <path
            d="M 188 104 L 214 114 M 176 122 L 214 128"
            stroke="#71717A"
            strokeWidth="0.9"
            strokeLinecap="round"
          />
          <path
            d="M 219 42 C 254 68, 276 102, 286 135 L 219 138 Z"
            fill="#FFFFFF"
            stroke="#18181B"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          <path
            d="M 234 94 C 246 108, 256 122, 260 135"
            stroke="#71717A"
            strokeWidth="0.9"
            strokeLinecap="round"
          />
          <path
            d="M 142 146 L 304 143 L 336 126"
            stroke="#18181B"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M 144 146 C 154 162, 176 168, 224 168 C 268 168, 290 158, 304 143 Z"
            fill="#FFFFFF"
            stroke="#18181B"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <line
            x1="158"
            y1="156"
            x2="288"
            y2="153"
            stroke="#52525B"
            strokeWidth="1"
            strokeLinecap="round"
          />
          <circle cx="192" cy="151" r="2.2" stroke="#18181B" strokeWidth="1" />
          <circle cx="210" cy="151" r="2.2" stroke="#18181B" strokeWidth="1" />
        </g>

        <g className="paper-dolphin">
          <path
            d="M 628 144 C 632 132, 646 128, 658 134 C 664 137, 668 142, 672 144 C 664 142, 656 140, 646 141 C 638 142, 632 144, 628 144 Z"
            fill="#FFFFFF"
            stroke="#27272A"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <path
            d="M 644 131 L 642 125 L 649 130"
            stroke="#27272A"
            strokeWidth="1.15"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
        <g className="paper-dolphin paper-dolphin-delayed">
          <path
            d="M 792 152 C 796 141, 808 138, 818 143 C 824 146, 827 150, 830 152 C 823 150, 816 148, 808 149 C 800 150, 795 152, 792 152 Z"
            fill="#FFFFFF"
            stroke="#27272A"
            strokeWidth="1.2"
            strokeLinejoin="round"
          />
          <path
            d="M 806 140 L 805 135 L 811 139"
            stroke="#27272A"
            strokeWidth="1.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>

        <g>
          <path
            d="M 1218 164 C 1236 150, 1256 148, 1278 149 C 1298 150, 1316 155, 1330 164"
            fill="#FFFFFF"
            stroke="#27272A"
            strokeWidth="1.35"
            strokeLinecap="round"
          />
          <path
            d="M 1266 149 L 1270 108 L 1282 108 L 1286 149 Z"
            fill="#FFFFFF"
            stroke="#18181B"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <line x1="1268" y1="122" x2="1284" y2="122" stroke="#52525B" strokeWidth="1" />
          <line x1="1267" y1="135" x2="1285" y2="135" stroke="#52525B" strokeWidth="1" />
          <rect
            x="1269"
            y="99"
            width="14"
            height="9"
            fill="#FFFFFF"
            stroke="#18181B"
            strokeWidth="1.25"
          />
          <path
            d="M 1267 99 L 1276 91 L 1285 99 Z"
            fill="#FFFFFF"
            stroke="#18181B"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <line
            x1="1276"
            y1="91"
            x2="1276"
            y2="86"
            stroke="#18181B"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
        </g>

        <path
          d="M 960 168 C 995 164, 1020 144, 1044 140 C 1068 136, 1086 148, 1078 160 C 1072 168, 1058 164, 1060 156"
          fill="#FFFFFF"
          stroke="#18181B"
          strokeWidth="1.45"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M 1018 166 C 1034 156, 1048 152, 1060 153"
          stroke="#52525B"
          strokeWidth="1"
          strokeLinecap="round"
        />
        <circle cx="1036" cy="133" r="1.5" stroke="#52525B" strokeWidth="1" />
        <circle cx="1028" cy="139" r="1.2" stroke="#52525B" strokeWidth="1" />

        <g className="paper-waves">
          <path
            d="M -20 174 C 60 162, 130 164, 210 176 C 290 188, 370 166, 450 172 C 530 178, 610 158, 690 172 C 770 186, 850 164, 930 174 C 1010 184, 1090 166, 1170 174 C 1250 182, 1350 164, 1460 174"
            stroke="#18181B"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <path
            d="M -10 190 C 80 180, 170 194, 260 186 C 350 178, 440 192, 540 184 C 640 176, 730 194, 830 184 C 930 174, 1030 192, 1130 184 C 1230 176, 1340 190, 1450 182"
            stroke="#52525B"
            strokeWidth="1.15"
            strokeLinecap="round"
          />
          <path
            d="M 110 198 C 190 194, 250 202, 340 196 M 580 198 C 660 192, 740 202, 820 196 M 1040 198 C 1120 193, 1200 201, 1290 196"
            stroke="#71717A"
            strokeWidth="1"
            strokeLinecap="round"
          />
        </g>
      </svg>
    </section>
  );
}
