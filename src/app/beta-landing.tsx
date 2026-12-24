import Link from "next/link"

export function BetaLanding() {
  return (
    <>
      <header>
        <div data-wordmark="" lang="en">
          <svg aria-hidden="true" viewBox="0 0 36 36">
            <rect width="36" height="36" rx="7" fill="currentColor"/>
            <path d="M5 11q6.5-8 13-2t13-2M5 19q6.5-8 13-2t13-2M5 27q6.5-8 13-2t13-2" fill="none" stroke="var(--paper)" strokeWidth="3" strokeLinecap="round"/>
          </svg>
          UNDA <span>Social</span>
        </div>
        <div data-access="">
          <time dateTime="2027-01-15">
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
              <rect x="3" y="5" width="18" height="16" rx="3"/>
              <path d="M7 3v4m10-4v4M3 10h18m-13 5h3"/>
            </svg>
            2027 წლის 15 იანვარი
          </time>
          <Link prefetch={false} href="/login">შესვლა</Link>
        </div>
      </header>
      <main>
        <div>
          <h1>შევხვდეთ <span>15 იანვარს</span></h1>
          <p>მალე <span lang="en">UNDA Social</span> დაგეხმარება შენი ბრენდისთვის პოსტების დაგეგმვაში, მომზადებასა და გამოქვეყნებაში.</p>
          <div data-links=""><a href="https://unda.pro/">გაიცანი UNDA
            <svg aria-hidden="true" width="19" height="19" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8">
              <path d="M4 16 16 4M5 4h11v11"/>
            </svg>
          </a><a data-secondary="" href="mailto:hello@unda.pro?subject=UNDA%20Social">მოგვწერე</a></div>
        </div>
        <svg data-dawn="" aria-hidden="true" viewBox="0 0 520 430" fill="none">
          <defs>
            <linearGradient id="unda-beta-sun" x2="0" y2="1">
              <stop stopColor="var(--sun)"/>
              <stop offset="1" stopColor="var(--sun-edge)"/>
            </linearGradient>
            <clipPath id="unda-beta-sky">
              <path d="M0 0H520V180C342 385 208 54 0 251Z"/>
            </clipPath>
          </defs>
          <g clipPath="url(#unda-beta-sky)">
            <circle cx="277" cy="213" r="199" fill="var(--mist)"/>
            <circle cx="277" cy="213" r="173" stroke="var(--accent)" strokeOpacity=".36" strokeDasharray="1 6" strokeLinecap="round" strokeWidth="2"/>
            <circle cx="277" cy="213" r="142" fill="url(#unda-beta-sun)"/>
          </g>
          <g stroke="var(--accent)" strokeLinecap="round">
            <path strokeWidth="5" d="M12 262C200 75 347 399 505 214"/>
            <path strokeWidth="4.6" d="M14 280C193 101 337 418 508 234"/>
            <path strokeWidth="4.2" d="M21 296C184 133 328 433 505 256"/>
            <path strokeWidth="3.8" d="M34 309C180 164 319 447 497 280"/>
            <path strokeWidth="3.4" d="M51 319C180 195 313 460 483 307"/>
            <path strokeWidth="3" d="M74 328C182 230 307 467 464 334"/>
            <path strokeWidth="2.6" d="M102 335C188 270 310 471 437 361"/>
            <path strokeWidth="2.2" d="M137 342C200 326 289 438 397 405"/>
          </g>
        </svg>
      </main>
    </>
  )
}
