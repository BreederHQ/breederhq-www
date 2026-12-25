/**
 * Server-side Lead Capture & Enrichment
 * Handles form submissions, enriches data, and distributes to multiple channels
 */

import {
  INTRO_CALL_VIDEO_PAGE_URL,
  formatHoldDate,
  formatHoldMonthDay,
  holdUntilDate,
  isHoldDate,
} from '../foundersIntroCall';
import {
  FOUNDERS_CLOSED_CODE,
  FOUNDERS_CLOSED_MESSAGE,
  isFoundersApplicationRefused,
} from '../foundersDeadline';

/**
 * Thrown by processLead for a Founders' Program application that arrives after
 * the program closed. Nothing has been sent or recorded when it is thrown.
 */
export class FoundersProgramClosedError extends Error {
  readonly code = FOUNDERS_CLOSED_CODE;
  constructor() {
    super(FOUNDERS_CLOSED_MESSAGE);
    this.name = 'FoundersProgramClosedError';
  }
}

/** 410 Gone: the Founders' Program application no longer exists. */
export function foundersClosedResponse(): Response {
  return new Response(
    JSON.stringify({
      success: false,
      code: FOUNDERS_CLOSED_CODE,
      error: FOUNDERS_CLOSED_MESSAGE,
    }),
    { status: 410, headers: { 'Content-Type': 'application/json' } }
  );
}

/** The refusal for this source at this time, or null when it may proceed. */
export function refuseIfFoundersClosed(source: string | undefined, now: Date): Response | null {
  return isFoundersApplicationRefused(source, now) ? foundersClosedResponse() : null;
}

export interface LeadData {
  email: string;
  name?: string;
  phone?: string;
  phone_e164?: string;
  company?: string;
  message?: string;
  interest?: string;
  interests?: string[];
  source?: string;
  /**
   * Idempotency key minted by the browser and reused across retries of a single
   * submission attempt. Generating it server-side would produce a fresh value on
   * every request and so would not survive the retry it exists to absorb.
   */
  submission_key?: string;
  /** The applicant's own website. Not the honeypot, which is `website`. */
  website_url?: string;
  /**
   * Self-reported attribution. Distinct from `utm_source`, which only sees
   * arrivals through a tagged link and is therefore blind to the two answers
   * that matter most: another breeder, and an AI assistant.
   */
  referral_source?: string;
  referral_detail?: string;
  /**
   * Qualification answers, sent as structured values as well as inside the
   * message text. The message is what a person reads in Slack; these are what
   * the triage screen sorts on, and prose cannot be sorted.
   */
  breeding_volume?: string;
  placement_modes?: string[];
  record_sources?: string[];
  website_ownership?: string;
  /**
   * Agreement to receive text messages, identified by the version of the
   * statement that was shown. The wording itself is NOT carried here: the
   * platform holds the canonical text for each version and records from its own
   * copy, because a sentence supplied by the client is a claim about what a page
   * displayed rather than evidence of it.
   */
  sms_consent?: boolean;
  sms_consent_version?: string;
  /** Applicant's stated preference for follow-up contact. One of: email | phone | sms. */
  contact_preference?: string;
  /** Where the program is based. One of: US | CA | OTHER (allowlisted in /api/contact). */
  country?: string;
  /** How soon they would start. One of: asap | within_month | few_months | exploring. */
  start_timing?: string;
  /**
   * The Founders' Program partnership acknowledgment version, set by
   * /api/contact from its own constant when the applicant ticked the box.
   * Never a value the browser supplied.
   */
  partnership_ack_version?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_term?: string;
  utm_content?: string;
  /** Set by /api/contact when the human check gave no answer. For the team only. */
  human_check_incomplete?: boolean;
}

const INTEREST_LABELS: Record<string, string> = {
  manage_breeding: 'Managing my breeding operation',
  offer_services: 'Offering my services to breeders',
  org_membership: 'Helping my organization or club manage membership & records',
  find_breeder: 'Finding a breeder or available animal',
  list_animals: 'Listing animals for sale',
  genetic_health: 'Genetic testing & health records',
  just_browsing: 'Just browsing / tell me more',
};

function formatInterests(lead: { interests?: string[]; interest?: string }): string[] {
  const list = lead.interests && lead.interests.length > 0
    ? lead.interests
    : lead.interest ? [lead.interest] : [];
  return list.map((v) => INTEREST_LABELS[v] || v);
}

function formatPhoneDisplay(lead: { phone?: string; phone_e164?: string }): string {
  return lead.phone || lead.phone_e164 || 'Not provided';
}

/**
 * Escape a value before interpolating it into an HTML email body.
 *
 * Every field here originates from a public, unauthenticated form, so a name
 * or kennel containing markup would otherwise be injected verbatim into both
 * the applicant's auto-reply and the internal notification.
 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface EnrichedLead extends LeadData {
  enrichment?: {
    person?: {
      name?: string;
      jobTitle?: string;
      linkedIn?: string;
      location?: string;
    };
    company?: {
      name?: string;
      domain?: string;
      industry?: string;
      employees?: number;
      location?: string;
      revenue?: string;
    };
  };
  utm?: {
    source?: string;
    medium?: string;
    campaign?: string;
    term?: string;
    content?: string;
  };
  metadata?: {
    ip?: string;
    userAgent?: string;
    referrer?: string;
    timestamp: string;
  };
}

interface ClearbitPersonResponse {
  id?: string;
  name?: {
    fullName?: string;
  };
  employment?: {
    title?: string;
    domain?: string;
  };
  linkedin?: {
    handle?: string;
  };
  location?: string;
}

interface ClearbitCompanyResponse {
  id?: string;
  name?: string;
  domain?: string;
  category?: {
    industry?: string;
  };
  metrics?: {
    employees?: number;
    estimatedAnnualRevenue?: string;
  };
  geo?: {
    city?: string;
    state?: string;
    country?: string;
  };
}

interface ClearbitCombinedResponse {
  person?: ClearbitPersonResponse;
  company?: ClearbitCompanyResponse;
}

/**
 * Enrich lead with Clearbit person data
 */
export async function enrichWithClearbitPerson(email: string): Promise<ClearbitPersonResponse | null> {
  const clearbitKey = import.meta.env.CLEARBIT_SECRET_KEY;

  if (!clearbitKey) {
    console.log('⚠️ Clearbit not configured, skipping person enrichment');
    return null;
  }

  try {
    const response = await fetch(
      `https://person.clearbit.com/v2/people/find?email=${encodeURIComponent(email)}`,
      {
        headers: {
          Authorization: `Bearer ${clearbitKey}`,
        },
      }
    );

    if (response.ok) {
      return await response.json();
    } else if (response.status === 404) {
      console.log('Clearbit person not found for:', email);
      return null;
    } else {
      console.error('Clearbit person enrichment failed:', response.status);
      return null;
    }
  } catch (error) {
    console.error('Failed to enrich person with Clearbit:', error);
    return null;
  }
}

/**
 * Enrich lead with Clearbit company data
 */
export async function enrichWithClearbitCompany(domain: string): Promise<ClearbitCompanyResponse | null> {
  const clearbitKey = import.meta.env.CLEARBIT_SECRET_KEY;

  if (!clearbitKey) {
    console.log('⚠️ Clearbit not configured, skipping company enrichment');
    return null;
  }

  try {
    const response = await fetch(
      `https://company.clearbit.com/v2/companies/find?domain=${encodeURIComponent(domain)}`,
      {
        headers: {
          Authorization: `Bearer ${clearbitKey}`,
        },
      }
    );

    if (response.ok) {
      return await response.json();
    } else if (response.status === 404) {
      console.log('Clearbit company not found for:', domain);
      return null;
    } else {
      console.error('Clearbit company enrichment failed:', response.status);
      return null;
    }
  } catch (error) {
    console.error('Failed to enrich company with Clearbit:', error);
    return null;
  }
}

/**
 * Enrich lead with Clearbit combined API (person + company)
 */
export async function enrichWithClearbit(email: string): Promise<ClearbitCombinedResponse | null> {
  const clearbitKey = import.meta.env.CLEARBIT_SECRET_KEY;

  if (!clearbitKey) {
    console.log('⚠️ Clearbit not configured, skipping enrichment');
    return null;
  }

  try {
    const response = await fetch(
      `https://person.clearbit.com/v2/combined/find?email=${encodeURIComponent(email)}`,
      {
        headers: {
          Authorization: `Bearer ${clearbitKey}`,
        },
      }
    );

    if (response.ok) {
      return await response.json();
    } else if (response.status === 404) {
      console.log('Clearbit data not found for:', email);
      return null;
    } else {
      console.error('Clearbit enrichment failed:', response.status);
      return null;
    }
  } catch (error) {
    console.error('Failed to enrich with Clearbit:', error);
    return null;
  }
}

/**
 * Alert noise control. Every rule below changes ONLY what our own team is sent:
 * the Slack notification (repeat skip, quiet domain, labels) and the labels line
 * in the New Lead alert email.
 *
 * The form backs the waitlist, the one way a breeder can reach us, so nothing
 * here may reject a submission, stop it being saved, or change what the
 * submitter sees or receives. A rule that is unsure does nothing: a missed
 * piece of noise costs a glance, a hidden or mislabeled breeder costs a lead.
 */

/** A repeat of the same email and message inside this window is not re-posted. */
const SLACK_DUPLICATE_WINDOW_MS = 7 * 24 * 60 * 60 * 1_000;
/** Hard cap on remembered submissions. Enforced by oldest-first eviction. */
const SLACK_DUPLICATE_MAX_KEYS = 2_000;

/**
 * Submissions already posted to Slack, keyed by normalized email + message,
 * valued by when. Insertion order is age order, which is what eviction relies
 * on. In-memory, so it is per-instance and resets on deploy; that is fine
 * because it only reduces noise, and a duplicate that slips through is posted
 * as it always was.
 */
const slackPosted = new Map<string, number>();
/** Posts still awaiting Slack's answer, so an overlapping repeat can wait on one. */
const slackInFlight = new Map<string, Promise<boolean>>();

function slackDuplicateKey(lead: { email: string; message?: string }): string | undefined {
  const message = (lead.message || '').replace(/\s+/g, ' ').trim().toLowerCase();
  // An empty message carries nothing to compare, so it is never a duplicate.
  if (!message) return undefined;
  return `${lead.email.trim().toLowerCase()}\n${message}`;
}

function wasPostedToSlack(key: string, now: number): boolean {
  const at = slackPosted.get(key);
  if (at === undefined) return false;
  if (now - at >= SLACK_DUPLICATE_WINDOW_MS) {
    slackPosted.delete(key);
    return false;
  }
  return true;
}

function rememberSlackPost(key: string, now: number): void {
  slackPosted.delete(key);
  if (slackPosted.size >= SLACK_DUPLICATE_MAX_KEYS) {
    for (const [k, at] of slackPosted) {
      if (now - at >= SLACK_DUPLICATE_WINDOW_MS) slackPosted.delete(k);
    }
    // A live flood keeps the map at the cap: evict oldest-first so it is
    // bounded by the cap and not by how many distinct submissions arrive.
    const evict = Math.ceil(SLACK_DUPLICATE_MAX_KEYS * 0.1);
    let i = 0;
    for (const k of slackPosted.keys()) {
      if (slackPosted.size < SLACK_DUPLICATE_MAX_KEYS || i++ >= evict) break;
      slackPosted.delete(k);
    }
  }
  slackPosted.set(key, now);
}

/**
 * Anything that suggests the sender is one of our own audience. Its presence
 * wins: a message that mentions any of these is never labeled. An investor's
 * description of our product (PRODUCT_DESCRIPTION) is the one thing not counted.
 */
const BREEDER_TERMS =
  /\b(breed(?:er|ers|ing|s)?|litters?|pupp(?:y|ies)|kittens?|foals?|kennels?|catter(?:y|ies)|rabbitr(?:y|ies)|dams?|sires?|studs?|whelp(?:ing|s)?|waitlists?|wait list|pedigrees?|dogs?|cats?|horses?|goats?|sheep|alpacas?|rabbits?|animals?|deposits?)\b/i;

/** Phrases that only appear in an unsolicited offer to a business. */
const SOLICITATION_STRONG: RegExp[] = [
  /\brates? as low as\b/i,
  /\b(?:fast |quick )?access to \$\s?\d[\d,]*(?:\s?k)?\s?(?:-|–|—|to)\s?\$?\s?\d/i,
  // A standalone dollar range written the way a lender writes it ("$100K–$500K").
  /\$\s?(?:\d[\d,.]*\s?[km]\b|\d{1,3}(?:,\d{3})+)\s?(?:-|–|—|to)\s?\$?\s?\d/i,
  /\b\d+(?:\.\d+)?\s?% (?:per month|a month|monthly)\b/i,
  /\bfund (?:your|their|its) growth\b/i,
  /\bqualify for (?:up to )?\$\s?\d/i,
  /\bfunding within \d+ (?:hours?|days?)\b/i,
  /\b(?:business|working capital|merchant) (?:loans?|financing|funding|capital|cash advance)\b/i,
];

/**
 * The opener is ordinary enough to appear in a genuine note, so it labels a
 * message only together with an ask for a call or a reply.
 */
const SOLICITATION_OPENER = /\b(?:companies|firms|businesses|startups) like (?:breederhq|yours)\b/i;
const SOLICITATION_CALL_ASK =
  /\b(?:quick (?:call|chat)|find \d+ minutes|walk you through|just reply|hop on a (?:quick )?call)\b/i;

/** Service categories that are only conclusive alongside an offer of them. */
const SOLICITATION_SERVICE =
  /\b(?:seo|link[- ]?building|backlinks?|guest posts?|web ?(?:site )?(?:design|development)|app development|mobile app development|software development|lead generation|digital marketing|marketing services|social media marketing|outsourc\w+)\b/i;
const SOLICITATION_OFFER = /\b(?:we|our (?:team|agency|company))\s+(?:can\s+|will\s+)?(?:offer|provide|specialize|build|design|develop|deliver|help)\b/i;

/**
 * Pitches that need two parts to be conclusive: what is being sold or sought,
 * and the words that make it an approach to us. Either part alone is ordinary
 * enough for a real enquiry.
 */
const SOLICITATION_PAIRS: [RegExp, RegExp][] = [
  // Cold outreach that offers its own way out.
  [
    /\bnot (?:interested|for you|relevant)\b/i,
    /\b(?:i|we) (?:won't|will not) (?:write|e-?mail|contact|message|reach out)(?: to)?(?: you)? again\b/i,
  ],
  // A freelancer or contractor asking for technical work. A service provider who
  // wants to work with breeders is a real lead, hence the technical role.
  [
    /\b(?:work with (?:you|your team)|join (?:you|your team)|help (?:you|your team|breederhq)\b[^.?!]{0,60}) as an? (?:remote )?(?:freelance|contract)/i,
    /\b(?:engineer|developer|programmer|full[- ]stack|QA)\b/i,
  ],
  // Selling reviews on software directories.
  [
    /\b(?:i|we) (?:do|write|sell|post|provide) (?:g2(?:\.com)?|capterra|trustpilot) reviews\b/i,
    /\b(?:price|reputation|rankings?|traffic)\b/i,
  ],
  // Selling an AI assistant or sales bot.
  [
    /\b(?:ai (?:(?:sales|digital|virtual) )?(?:assistant|agent|receptionist|chatbot)|sales bot)\b/i,
    /\b(?:i|we) help (?:businesses|companies|teams|firms) like yours\b/i,
  ],
];

/** Phrases that are a pitch by themselves, and are specific to the sender's offer. */
const SOLICITATION_APPROACH: RegExp[] = [
  // A job application.
  /\bmy (?:cv|resume|r\u00e9sum\u00e9) is (?:available|attached)\b/i,
  // Selling videos to software companies.
  /\b(?:i|we) (?:make|create|produce) (?:[a-z-]+ ){0,2}videos for (?:(?:software|saas|tech|b2b) (?:teams|companies|brands|businesses|startups)|(?:businesses|companies) like yours)\b/i,
  // Selling contact lists.
  /\b(?:i|we) (?:provide|offer|sell|supply)\b[^.?!]{0,40}\bb2b (?:contact (?:data|lists?|databases?)|e-?mail lists?|lead lists?)\b/i,
  // Buying our data.
  /\blicense (?:de-identified|anonymi[sz]ed) (?:business )?data\b/i,
];

/**
 * Words for what we make. Someone offering to buy or back the company names the
 * product, so these do not count as a breeder speaking in that one test.
 */
const PRODUCT_DESCRIPTION =
  /\b(?:(?:(?:dog|animal|livestock) )?breed(?:er|ing)(?:[- ](?:management|record[- ]keeping))? (?:software|saas|platform|technology|app)|(?:software|saas|platform|app) for (?:(?:dog|animal|livestock) )?breeders)\b/gi;

/*
 * The company has to end its clause. A word after it usually continues an
 * ordinary purchase ("buy BreederHQ to ...", "your business or enterprise tier").
 */
const COMPANY_END = String.raw`(?=\s*(?:$|[.?!,;:)])|\s+outright\b)`;
const US = String.raw`(?:breederhq|your (?:company|business))` + COMPANY_END;
const YOUR_COMPANY = String.raw`your (?:company|business)` + COMPANY_END;

/**
 * Asking to buy or invest in us, which needs no second signal. Plain buy never
 * pairs with the brand name, because that is also the product's name.
 */
const INVESTOR_APPROACH: RegExp[] = [
  new RegExp(String.raw`\b(?:acquir(?:e|ing)|acquisition of|buy(?:ing)? out|invest(?:ing|ment)? in) ` + US, 'i'),
  new RegExp(String.raw`\b(?:buy|buying|purchas(?:e|ing)) ` + YOUR_COMPANY, 'i'),
  new RegExp(String.raw`\b(?:are|would) you (?:be )?(?:open to|consider(?:ing)?|interested in) selling ` + US, 'i'),
  /\b(?:are|would) you (?:be )?open to (?:an? )?(?:acquisition|buyout|outside investment)\b/i,
];

/** Buying into software companies as a class. */
const INVESTOR_CLASS =
  /\b(?:back|backing(?: of)?|invest(?:ing|ment)? in|acquire|acquiring) (?:(?:early[- ]stage|small|niche|vertical|b2b|founder[- ]led) )?(?:software|saas|tech|technology) (?:companies|businesses|startups)\b/i;

/*
 * Otherwise two things are needed: that the sender's side backs or buys
 * companies or software, and separate words that turn this on us. An employer's
 * name and praise for the product are what a customer writes too.
 */
const COMPANY_KIND = String.raw`(?:(?:early[- ]stage|small|niche|vertical|b2b|founder[- ]led|profitable|bootstrapped|great),? (?:and )?){0,3}`;
const INVESTS = new RegExp(
  String.raw`\b(?:(?:back(?:s|ing(?: of)?)?|buy(?:s|ing)?|invest(?:s|ing|ment)? in|acquir(?:e|es|ing))(?: and (?:operate|grow|run)s?)? ` +
    String.raw`(?:(?:one|an?) ${COMPANY_KIND}(?:software|saas|tech|technology) (?:company|business)|${COMPANY_KIND}(?:(?:software|saas|tech|technology) )?(?:companies|businesses|startups))` +
    String.raw`|(?:backs|invests? in|acquires) (?:software|saas)(?! for\b))\b`,
  'i'
);
/** Removed before the aimed-at-us test, so one clause cannot supply both halves. */
const INVESTS_ALL = new RegExp(INVESTS.source, 'gi');
const AIMED_AT_US: RegExp[] = [
  new RegExp(
    String.raw`\b(?:would (?:like|love) to|wants? to|hop(?:e|es|ing) to|looking to|keen (?:on|to)|interested in|seeking to) (?:back(?:ing)?|buy(?:ing)?|acquir(?:e|ing)|invest(?:ing)? in) ` + US,
    'i'
  ),
  /\b(?:a (?:(?:great|good|strong|natural|potential) )?fit for (?:our (?:fund|firm|family office|portfolio|thesis|group))|fits? our (?:thesis|criteria|mandate|portfolio))/i,
  /\b(?:breederhq|your (?:company|business|software|platform)) (?:looks|seems|appears) (?:like )?(?:it (?:could|may|might) be )?(?:an? )?(?:(?:great|good|strong|natural|potential|interesting) )?fit\b(?! for (?:my|me|our)\b)/i,
  /\b(?:breederhq|your (?:company|business))\b[^.?!]{0,40}\bcaught (?:our|my) (?:eye|attention)\b/i,
  /\bwould you be open to (?:an? )?(?:(?:quick|short|brief) )?(?:call|chat|conversation|intro)\b/i,
  /\bwho (?:should|can|do) (?:i|we) (?:ask|talk to|speak (?:to|with)|contact)\s*\?/i,
];

/** A search for one company is both at once, but only from a kind of investor. */
const INVESTOR_KIND =
  /\b(?:family office|private equity|search fund|venture (?:capital|fund|firm)|investment (?:firm|fund|group)|holding company|holdco|investors?)\b/i;
const ONE_COMPANY = String.raw`(?:one|an?) ${COMPANY_KIND}(?:software|saas|tech|technology) (?:company|business)`;
const INVESTOR_SEARCH = new RegExp(
  String.raw`\b(?:(?:looking for|seeking) ${ONE_COMPANY} to (?:partner with|back|buy|acquire|invest in)` +
    String.raw`|(?:looking|hop(?:e|es|ing)|seeking|aim(?:s|ing)?|wants?) to (?:back|buy|acquire|invest in)(?: and (?:operate|grow|run))? ${ONE_COMPANY})\b`,
  'i'
);

/** Someone asking about using the product is a customer, whoever employs them. */
const CUSTOMER_WORDS =
  /\b(?:import(?:ing)?|(?:our|my) (?:own )?(?:records|farm|ranch|herd|flock|data|account|office)|sign(?:ing)? up|free trial|pricing|subscri(?:be|ption))\b/i;

function isInvestorApproach(text: string): boolean {
  if (CUSTOMER_WORDS.test(text)) return false;
  if (INVESTOR_APPROACH.some((re) => re.test(text))) return true;
  if (INVESTOR_CLASS.test(text)) return true;
  if (INVESTOR_KIND.test(text) && INVESTOR_SEARCH.test(text)) return true;
  if (!INVESTS.test(text)) return false;
  const rest = text.replace(INVESTS_ALL, ' ');
  return AIMED_AT_US.some((re) => re.test(rest));
}

/**
 * True only for a clear approach to sell to, invest in or work for us: a
 * conclusive phrase, an investor or acquirer approach, a service category
 * together with an offer of it, one of the pairs above, or the opener together
 * with a call ask, and nothing breeder-related anywhere in the message.
 * Everything else is false, so a real breeder is not labeled.
 */
export function isLikelySolicitation(message?: string): boolean {
  const text = (message || '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return false;
  // "Your breeding software" reads as "your software", so the rest still parses.
  const withoutProduct = text.replace(PRODUCT_DESCRIPTION, 'software');
  if (!BREEDER_TERMS.test(withoutProduct) && isInvestorApproach(withoutProduct)) return true;
  if (BREEDER_TERMS.test(text)) return false;
  if (SOLICITATION_STRONG.some((re) => re.test(text))) return true;
  if (SOLICITATION_APPROACH.some((re) => re.test(text))) return true;
  if (SOLICITATION_PAIRS.some(([what, approach]) => what.test(text) && approach.test(text))) return true;
  if (SOLICITATION_SERVICE.test(text) && SOLICITATION_OFFER.test(text)) return true;
  return SOLICITATION_OPENER.test(text) && SOLICITATION_CALL_ASK.test(text);
}

/** User agents in which an automation tool names itself. */
const AUTOMATION_USER_AGENT = /HeadlessChrome|Lightpanda|Puppeteer|Playwright|PhantomJS/i;

/** True only when the user agent names an automation tool; a missing or unusual one is not evidence. */
export function isLikelyAutomated(userAgent?: string): boolean {
  return AUTOMATION_USER_AGENT.test(userAgent || '');
}

/**
 * The labels that quiet a post. The automation label follows the
 * user agent alone and says nothing about who the sender is. A label never
 * changes how a submission is saved or answered.
 */
function quietLabels(lead: EnrichedLead, solicitation: boolean): string[] {
  const automated = isLikelyAutomated(lead.metadata?.userAgent);
  return [
    ...(solicitation ? ['Possible Solicitation'] : []),
    ...(automated ? ['Likely Automated'] : []),
  ];
}

const HUMAN_CHECK_LABEL = 'Human Check Not Completed';

/** Every label our team sees. The human check mark is informational and quiets nothing. */
function alertLabels(lead: EnrichedLead, solicitation: boolean): string[] {
  return [
    ...quietLabels(lead, solicitation),
    ...(lead.human_check_incomplete ? [HUMAN_CHECK_LABEL] : []),
  ];
}

/** A sender domain stays quiet for this long after a post labeled Possible Solicitation from it. */
const SOLICITOR_DOMAIN_WINDOW_MS = 90 * 24 * 60 * 60 * 1_000;
/** Hard cap on remembered domains. Enforced by oldest-first eviction. */
const SOLICITOR_DOMAIN_MAX_KEYS = 500;

/**
 * Domains that sent a post labeled Possible Solicitation, valued by when.
 * Insertion order is age order, which eviction relies on. In-memory, so it is
 * per-instance and resets on deploy; that is fine because it only reduces
 * noise, and a post that slips through is made as it always was.
 */
const solicitorDomains = new Map<string, number>();

/**
 * Labeled posts still awaiting Slack's answer, by sender domain. The domain is
 * remembered only after Slack accepts, so without this a burst of distinct
 * senders from one new domain would all see an empty map and all post.
 */
const solicitorInFlight = new Map<string, Promise<boolean>>();

/**
 * Free and consumer mail providers. Many unrelated people share these domains,
 * so one pitch from one of them must never quiet the rest.
 */
const FREE_MAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com',
  'yahoo.com', 'yahoo.co.uk', 'yahoo.ca', 'yahoo.com.au', 'yahoo.de', 'yahoo.fr', 'yahoo.es', 'yahoo.it',
  'yahoo.co.in', 'yahoo.co.jp', 'yahoo.com.br', 'yahoo.com.mx', 'ymail.com', 'rocketmail.com',
  'mail.ru', 'inbox.ru', 'list.ru', 'bk.ru', 'qq.com', '163.com', '126.com', 'sina.com', 'naver.com',
  'web.de', 'orange.fr', 'free.fr', 'libero.it', 'rediffmail.com', 'shaw.ca', 'rogers.com', 'sympatico.ca',
  'btinternet.com', 'sky.com', 'live.ca', 'outlook.ca',
  'outlook.com', 'hotmail.com', 'hotmail.co.uk', 'live.com', 'msn.com',
  'icloud.com', 'me.com', 'mac.com',
  'aol.com',
  'proton.me', 'protonmail.com', 'pm.me',
  'gmx.com', 'gmx.net', 'gmx.de',
  'mail.com', 'zoho.com', 'zohomail.com',
  'yandex.com', 'yandex.ru',
  'comcast.net', 'att.net', 'verizon.net', 'sbcglobal.net', 'bellsouth.net',
  'cox.net', 'charter.net', 'earthlink.net', 'optonline.net', 'frontier.com',
  'windstream.net', 'juno.com', 'fastmail.com', 'hey.com', 'tutanota.com',
]);

/** The sender's company domain, or undefined for a free mail provider or a malformed address. */
function companyDomain(email: string): string | undefined {
  const at = email.lastIndexOf('@');
  if (at < 0) return undefined;
  const domain = email.slice(at + 1).trim().toLowerCase().replace(/\.$/, '');
  if (!domain.includes('.') || FREE_MAIL_DOMAINS.has(domain)) return undefined;
  return domain;
}

function isSolicitorDomain(domain: string, now: number): boolean {
  const at = solicitorDomains.get(domain);
  if (at === undefined) return false;
  if (now - at >= SOLICITOR_DOMAIN_WINDOW_MS) {
    solicitorDomains.delete(domain);
    return false;
  }
  return true;
}

function rememberSolicitorDomain(domain: string, now: number): void {
  solicitorDomains.delete(domain);
  if (solicitorDomains.size >= SOLICITOR_DOMAIN_MAX_KEYS) {
    for (const [d, at] of solicitorDomains) {
      if (now - at >= SOLICITOR_DOMAIN_WINDOW_MS) solicitorDomains.delete(d);
    }
    const evict = Math.ceil(SOLICITOR_DOMAIN_MAX_KEYS * 0.1);
    let i = 0;
    for (const d of solicitorDomains.keys()) {
      if (solicitorDomains.size < SOLICITOR_DOMAIN_MAX_KEYS || i++ >= evict) break;
      solicitorDomains.delete(d);
    }
  }
  solicitorDomains.set(domain, now);
}

/**
 * Slack reads `<`, `>` and `&` as control syntax in message text, so every
 * value from the public form is escaped before it is interpolated. Without it,
 * a `<!here>` typed into any field would alert the channel, including from a
 * post that is deliberately quiet.
 */
function slackEscape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * The Slack request body. A labeled post (possible solicitation, likely
 * automated) keeps every field, so a misread real lead is still fully readable,
 * but drops the urgency styling and the channel-wide mention so it does not
 * alert anyone.
 */
export function buildSlackPayload(lead: EnrichedLead, solicitation: boolean): { text: string; blocks: any[] } {
  const label = alertLabels(lead, solicitation).join(' / ');
  const quiet = quietLabels(lead, solicitation).length > 0;
  const mark = !quiet && label ? ` (${label})` : '';
  const blocks: any[] = [
    {
      type: 'header',
      text: {
        type: 'plain_text',
        text: quiet ? label : `🎯 New Lead Submitted!${mark}`,
      },
    },
    {
      type: 'section',
      fields: [
        { type: 'mrkdwn', text: `*Name:*\n${slackEscape(lead.name || 'Not provided')}` },
        { type: 'mrkdwn', text: `*Email:*\n${slackEscape(lead.email)}` },
        { type: 'mrkdwn', text: `*Phone:*\n${slackEscape(lead.phone || 'Not provided')}` },
        { type: 'mrkdwn', text: `*Company:*\n${slackEscape(lead.company || lead.enrichment?.company?.name || 'Not provided')}` },
      ],
    },
  ];

  // Add interests if provided (multi-select supported)
  const interestList = formatInterests(lead);
  if (interestList.length > 0) {
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*Interested in:*\n${interestList.map((i) => `• ${slackEscape(i)}`).join('\n')}`,
      },
    });
  }

  // Add message if provided
  if (lead.message) {
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*Message:*\n${slackEscape(lead.message)}`,
      },
    });
  }

  // Add enrichment data if available
  if (lead.enrichment?.company) {
    const company = lead.enrichment.company;
    const companyInfo: string[] = [];

    if (company.name) companyInfo.push(`*Company:* ${slackEscape(company.name)}`);
    if (company.industry) companyInfo.push(`*Industry:* ${slackEscape(company.industry)}`);
    if (company.employees) companyInfo.push(`*Employees:* ${company.employees}`);
    if (company.location) companyInfo.push(`*Location:* ${slackEscape(company.location)}`);

    if (companyInfo.length > 0) {
      blocks.push({
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*Company Insights:*\n${companyInfo.join('\n')}`,
        },
      });
    }
  }

  if (lead.enrichment?.person?.jobTitle) {
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*Job Title:* ${slackEscape(lead.enrichment.person.jobTitle)}`,
      },
    });
  }

  // Add UTM attribution if available
  if (lead.utm?.source || lead.utm?.campaign) {
    const utmInfo: string[] = [];
    if (lead.utm.source) utmInfo.push(`*Source:* ${slackEscape(lead.utm.source)}`);
    if (lead.utm.campaign) utmInfo.push(`*Campaign:* ${slackEscape(lead.utm.campaign)}`);
    if (lead.utm.medium) utmInfo.push(`*Medium:* ${slackEscape(lead.utm.medium)}`);

    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*Attribution:*\n${utmInfo.join('\n')}`,
      },
    });
  }

  const identity = `Name: ${slackEscape(lead.name || 'Not provided')}\nEmail: ${slackEscape(lead.email)}`;
  return {
    text: quiet
      ? `${label}\n${identity}`
      : `<!here> 🚨 New Lead Submitted${mark}\n${identity}`,
    blocks,
  };
}

/**
 * Send lead notification to Slack
 *
 * @param webhookUrl defaults to the configured webhook; tests pass their own
 *   because `import.meta.env` exists only inside the Astro build.
 */
export async function sendToSlack(
  lead: EnrichedLead,
  webhookUrl: string | undefined = import.meta.env.SLACK_WEBHOOK_URL,
  now: number = Date.now()
): Promise<boolean> {
  if (!webhookUrl) {
    console.log('⚠️ Slack webhook not configured, skipping notification');
    return false;
  }

  // A company domain that already sent a labeled pitch stays quiet, unless the
  // message is from a breeder (breeder terms and no label): that is posted under
  // the usual rules. Like
  // a repeat skip, this is not a delivery and returns false; the submission is
  // saved and answered exactly as before.
  const domain = companyDomain(lead.email);
  const fromBreeder = BREEDER_TERMS.test(lead.message || '') && !isLikelySolicitation(lead.message);
  if (!domain || fromBreeder) {
    return deliverToSlack(lead, webhookUrl, now);
  }

  // A labeled post from this domain that is still in flight decides the outcome
  // for everyone behind it: wait for it, then look again. If it failed, the
  // domain is not remembered and the next sender posts (a skip is never
  // covered for by a failed post).
  for (;;) {
    if (isSolicitorDomain(domain, now)) {
      console.log('Slack notification skipped: sender domain already sent a possible solicitation');
      return false;
    }
    const pending = solicitorInFlight.get(domain);
    if (!pending) break;
    await pending;
  }

  if (!isLikelySolicitation(lead.message)) return deliverToSlack(lead, webhookUrl, now);

  // Registered in the same synchronous step as the check above, so overlapping
  // senders cannot both reach this point.
  const labeled = deliverToSlack(lead, webhookUrl, now);
  solicitorInFlight.set(domain, labeled);
  void labeled.then(() => {
    if (solicitorInFlight.get(domain) === labeled) solicitorInFlight.delete(domain);
  });
  return labeled;
}

/** Repeat suppression, then the post. Domain quieting has already been decided. */
async function deliverToSlack(
  lead: EnrichedLead,
  webhookUrl: string,
  now: number
): Promise<boolean> {
  const duplicateKey = slackDuplicateKey(lead);
  if (!duplicateKey) return postToSlack(lead, webhookUrl, undefined, now);

  // The same email and message already posted this week: skip the post only.
  // The submission is otherwise processed exactly as any other. A repeat that
  // arrives while the first post is still in flight waits for its outcome, and
  // posts itself only if that one failed, so a failed post is never covered
  // for by a skip. A skip is not a delivery: the platform write (or any other
  // channel) is what carries a repeat, and returning false only surfaces the
  // case where nothing recorded this submission, exactly as it would have
  // before suppression existed. Reporting a skip as delivered could answer
  // "received" for a submission whose current fields reached no channel.
  for (;;) {
    if (wasPostedToSlack(duplicateKey, now)) {
      console.log('Slack notification skipped: repeat of a recent submission');
      return false;
    }
    const pending = slackInFlight.get(duplicateKey);
    if (!pending) break;
    if (await pending) {
      console.log('Slack notification skipped: repeat of a recent submission');
      return false;
    }
  }

  // The in-flight entry is set in the same synchronous step as the check
  // above, so overlapping identical submissions cannot both reach this point.
  const post = postToSlack(lead, webhookUrl, duplicateKey, now);
  slackInFlight.set(duplicateKey, post);
  void post.then(() => {
    if (slackInFlight.get(duplicateKey) === post) slackInFlight.delete(duplicateKey);
  });
  return post;
}

/** The post itself. Never throws; remembers the submission only once Slack accepted it. */
async function postToSlack(
  lead: EnrichedLead,
  webhookUrl: string,
  duplicateKey: string | undefined,
  now: number
): Promise<boolean> {
  try {
    const solicitation = isLikelySolicitation(lead.message);
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildSlackPayload(lead, solicitation)),
      // Bounds a stalled webhook so it cannot hold the submitter's response or
      // an overlapping repeat's in-flight wait; the catch below returns false.
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) {
      console.error('Slack notification failed:', response.status, await response.text());
      return false;
    }

    if (duplicateKey) rememberSlackPost(duplicateKey, now);
    // Only a pitch read from the message teaches the domain, never an automated
    // user agent; a free mail provider never does.
    if (solicitation) {
      const domain = companyDomain(lead.email);
      if (domain) rememberSolicitorDomain(domain, now);
    }
    console.log('✅ Slack notification sent');
    return true;
  } catch (error) {
    console.error('Failed to send Slack notification:', error);
    return false;
  }
}

/**
 * Why no reminder is scheduled for a launch_waitlist submission, as the
 * platform's insert response names it.
 */
export type TourReminderSkipReason =
  | 'booked'
  | 'closed'
  | 'recent_reminder'
  | 'superseded'
  | 'not_scheduled';

/**
 * The applicant's tour status, as the platform reports it in its insert
 * response for a launch_waitlist submission.
 */
export interface TourStatus {
  status: 'booked' | 'not_booked';
  bookedStartTime: string | null;
  reminderDueAt: string | null;
  reminderSkipReason: TourReminderSkipReason | null;
}

/** What the platform channel reports: whether the lead was recorded, and its tour status when the platform sent a valid one. */
export interface PlatformResult {
  ok: boolean;
  tour?: TourStatus;
}

const TOUR_REMINDER_SKIP_REASONS: ReadonlySet<string> = new Set([
  'booked',
  'closed',
  'recent_reminder',
  'superseded',
  'not_scheduled',
]);

/** An ISO 8601 instant with an explicit offset, the only time shape the platform sends. */
const ISO_INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-](\d{2}):(\d{2}))$/;

/**
 * True only for a real instant in that shape. Date.parse normalizes some
 * impossible values (Feb 31 becomes Mar 3), so each calendar and clock
 * component is checked to survive a round trip unchanged.
 */
function isIsoInstant(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = ISO_INSTANT.exec(value);
  if (!m || !Number.isFinite(Date.parse(value))) return false;

  const [year, month, day, hour, minute] = [m[1], m[2], m[3], m[4], m[5]].map(Number);
  const second = m[6] === undefined ? 0 : Number(m[6]);
  const local = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  const roundTrips =
    local.getUTCFullYear() === year &&
    local.getUTCMonth() === month - 1 &&
    local.getUTCDate() === day &&
    local.getUTCHours() === hour &&
    local.getUTCMinutes() === minute &&
    local.getUTCSeconds() === second;
  const offsetValid =
    m[7] === undefined || (Number(m[7]) <= 23 && Number(m[8]) <= 59);
  return roundTrips && offsetValid;
}

/**
 * Read the `tour` object out of the platform's insert response.
 *
 * Returns undefined for anything that is not exactly the documented shape: a
 * missing object (an API that predates it), a missing field, an unknown status
 * or reason, an unparseable time, or a not-booked status that carries neither a
 * reminder time nor a reason for having none. The alert then says the status is
 * unavailable, which is true, instead of stating something the platform did not
 * say.
 */
export function parseTourStatus(value: unknown): TourStatus | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;

  if (v.status !== 'booked' && v.status !== 'not_booked') return undefined;
  if (v.bookedStartTime !== null && !isIsoInstant(v.bookedStartTime)) return undefined;
  if (v.reminderDueAt !== null && !isIsoInstant(v.reminderDueAt)) return undefined;
  if (
    v.reminderSkipReason !== null &&
    (typeof v.reminderSkipReason !== 'string' || !TOUR_REMINDER_SKIP_REASONS.has(v.reminderSkipReason))
  ) {
    return undefined;
  }
  if (v.status === 'not_booked' && v.reminderDueAt === null && v.reminderSkipReason === null) {
    return undefined;
  }

  return {
    status: v.status,
    bookedStartTime: v.bookedStartTime as string | null,
    reminderDueAt: v.reminderDueAt as string | null,
    reminderSkipReason: v.reminderSkipReason as TourReminderSkipReason | null,
  };
}

/** Breeder-facing times in the alert are Central, where the founders work. */
const ALERT_TIME_ZONE = 'America/Chicago';

function centralParts(iso: string, withTime: boolean): Record<string, string> {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: ALERT_TIME_ZONE,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    ...(withTime ? { hour: 'numeric', minute: '2-digit', hour12: true } : {}),
  }).formatToParts(new Date(iso));
  const out: Record<string, string> = {};
  for (const p of parts) out[p.type] = p.value;
  return out;
}

/** "Tue Oct 6, 4:33 AM CT". */
export function formatCentralDateTime(iso: string): string {
  const p = centralParts(iso, true);
  return `${p.weekday} ${p.month} ${p.day}, ${p.hour}:${p.minute} ${p.dayPeriod} CT`;
}

/** "Tue Oct 6", with the year added when it is not the current Central year. */
export function formatCentralDate(iso: string, now: Date): string {
  const p = centralParts(iso, false);
  const currentYear = centralParts(now.toISOString(), false).year;
  return p.year === currentYear
    ? `${p.weekday} ${p.month} ${p.day}`
    : `${p.weekday} ${p.month} ${p.day}, ${p.year}`;
}

/**
 * The one line the New Lead alert shows under "Tour" for a launch_waitlist
 * submission. `now` decides whether a booked start is still ahead.
 */
export function describeTour(tour: TourStatus | undefined, now: Date): string {
  if (!tour) return 'Tour status unavailable.';

  if (tour.status === 'booked') {
    if (!tour.bookedStartTime) return 'Already booked.';
    return Date.parse(tour.bookedStartTime) > now.getTime()
      ? `Already booked for ${formatCentralDateTime(tour.bookedStartTime)}.`
      : `Toured on ${formatCentralDate(tour.bookedStartTime, now)}.`;
  }

  if (tour.reminderDueAt) {
    return `Not booked yet. If they haven't booked by ${formatCentralDateTime(tour.reminderDueAt)}, they'll get one reminder email with their booking link.`;
  }

  switch (tour.reminderSkipReason) {
    case 'closed':
      return 'Not booked yet. No reminder will be sent: this application is closed.';
    case 'recent_reminder':
      return 'Not booked yet. No reminder will be sent: they already got one this week.';
    case 'superseded':
      return 'Not booked yet. No reminder will be sent: a newer application from them is pending.';
    case 'not_scheduled':
      return 'Not booked yet. No reminder is scheduled for this application.';
    case 'booked':
      // No current booking, but a booking event landed at or after this
      // application, so they acted on the link and no reminder follows.
      return 'Not booked yet. No reminder will be sent.';
    default:
      // parseTourStatus never yields this combination.
      return 'Tour status unavailable.';
  }
}

/**
 * The New Lead alert body. `tour` is the platform's answer for this
 * submission, absent when the platform did not send a valid one.
 */
export function buildLeadAlertHtml(lead: EnrichedLead, tour: TourStatus | undefined, now: Date = new Date()): string {
  const label = alertLabels(lead, isLikelySolicitation(lead.message)).join(' / ');
  return `
    <h2>🎯 New Lead from BreederHQ Website</h2>
    ${label ? `<p><strong>${label}</strong></p>` : ''}

    <h3>Contact Information:</h3>
    <ul>
      <li><strong>Name:</strong> ${escapeHtml(lead.name || 'Not provided')}</li>
      <li><strong>Email:</strong> ${escapeHtml(lead.email)}</li>
      <li><strong>Phone:</strong> ${escapeHtml(formatPhoneDisplay(lead))}${lead.phone_e164 && lead.phone && lead.phone !== lead.phone_e164 ? ` <em>(${escapeHtml(lead.phone_e164)})</em>` : ''}</li>
      <li><strong>Company:</strong> ${escapeHtml(lead.company || lead.enrichment?.company?.name || 'Not provided')}</li>
      ${(() => {
        const list = formatInterests(lead);
        return list.length > 0 ? `<li><strong>Interested in:</strong><ul>${list.map((i) => `<li>${escapeHtml(i)}</li>`).join('')}</ul></li>` : '';
      })()}
    </ul>

    ${lead.source === 'launch_waitlist' ? `
      <h3>Tour:</h3>
      <p>${escapeHtml(describeTour(tour, now))}</p>
    ` : ''}

    ${lead.message ? `
      <h3>Message:</h3>
      <p>${escapeHtml(lead.message)}</p>
    ` : ''}

    ${lead.enrichment?.person ? `
      <h3>Person Intelligence:</h3>
      <ul>
        ${lead.enrichment.person.jobTitle ? `<li><strong>Job Title:</strong> ${escapeHtml(lead.enrichment.person.jobTitle)}</li>` : ''}
        ${lead.enrichment.person.location ? `<li><strong>Location:</strong> ${escapeHtml(lead.enrichment.person.location)}</li>` : ''}
        ${lead.enrichment.person.linkedIn ? `<li><strong>LinkedIn:</strong> ${escapeHtml(lead.enrichment.person.linkedIn)}</li>` : ''}
      </ul>
    ` : ''}

    ${lead.enrichment?.company ? `
      <h3>Company Intelligence:</h3>
      <ul>
        ${lead.enrichment.company.name ? `<li><strong>Company:</strong> ${escapeHtml(lead.enrichment.company.name)}</li>` : ''}
        ${lead.enrichment.company.industry ? `<li><strong>Industry:</strong> ${escapeHtml(lead.enrichment.company.industry)}</li>` : ''}
        ${lead.enrichment.company.employees ? `<li><strong>Employees:</strong> ${escapeHtml(String(lead.enrichment.company.employees))}</li>` : ''}
        ${lead.enrichment.company.location ? `<li><strong>Location:</strong> ${escapeHtml(lead.enrichment.company.location)}</li>` : ''}
        ${lead.enrichment.company.domain ? `<li><strong>Website:</strong> ${escapeHtml(lead.enrichment.company.domain)}</li>` : ''}
      </ul>
    ` : ''}

    ${lead.utm?.source || lead.source ? `
      <h3>Source Information:</h3>
      <ul>
        <li><strong>Source:</strong> ${escapeHtml(lead.source || 'Direct')}</li>
        ${lead.utm?.source ? `<li><strong>UTM Source:</strong> ${escapeHtml(lead.utm.source)}</li>` : ''}
        ${lead.utm?.campaign ? `<li><strong>UTM Campaign:</strong> ${escapeHtml(lead.utm.campaign)}</li>` : ''}
        ${lead.utm?.medium ? `<li><strong>UTM Medium:</strong> ${escapeHtml(lead.utm.medium)}</li>` : ''}
        ${lead.utm?.term ? `<li><strong>UTM Term:</strong> ${escapeHtml(lead.utm.term)}</li>` : ''}
        ${lead.utm?.content ? `<li><strong>UTM Content:</strong> ${escapeHtml(lead.utm.content)}</li>` : ''}
      </ul>
    ` : ''}

    <p><em>Received: ${escapeHtml(lead.metadata?.timestamp || new Date().toISOString())}</em></p>
  `;
}

/**
 * Send email notification via Resend
 */
export async function sendToResend(lead: EnrichedLead, tour?: TourStatus): Promise<boolean> {
  const resendApiKey = import.meta.env.RESEND_API_KEY;
  const notificationEmail = import.meta.env.NOTIFICATION_EMAIL;

  if (!resendApiKey || !notificationEmail) {
    console.log('⚠️ Resend not configured, skipping email notification');
    return false;
  }

  const emailHtml = buildLeadAlertHtml(lead, tour);

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${resendApiKey}`,
      },
      body: JSON.stringify({
        from: 'BreederHQ Leads <leads@mail.breederhq.com>',
        to: notificationEmail,
        subject: `🎯 New Lead: ${lead.name || lead.email}`,
        html: emailHtml,
      }),
    });

    if (!response.ok) {
      console.error('Resend email failed:', response.status, await response.text());
      return false;
    }

    console.log('✅ Email notification sent');
    return true;
  } catch (error) {
    console.error('Failed to send email notification:', error);
    return false;
  }
}

/**
 * Send lead to HubSpot CRM
 */
export async function sendToHubSpot(lead: EnrichedLead): Promise<boolean> {
  const hubspotApiKey = import.meta.env.HUBSPOT_API_KEY;

  if (!hubspotApiKey) {
    console.log('⚠️ HubSpot not configured, skipping');
    return false;
  }

  const nameParts = lead.name?.split(' ') || [];
  const firstname = nameParts[0] || '';
  const lastname = nameParts.slice(1).join(' ') || '';

  const contactData = {
    properties: {
      email: lead.email,
      firstname,
      lastname,
      phone: lead.phone || '',
      company: lead.company || lead.enrichment?.company?.name || '',
      message: lead.message || '',
      hs_lead_status: 'NEW',
      leadsource: lead.source || 'website',
      ...((() => {
        const list = formatInterests(lead);
        return list.length > 0 ? { bhq_interest: list.join('; ') } : {};
      })()),
      ...(lead.phone_e164 ? { phone: lead.phone_e164 } : {}),
      ...(lead.utm?.source && { utm_source: lead.utm.source }),
      ...(lead.utm?.campaign && { utm_campaign: lead.utm.campaign }),
      ...(lead.utm?.medium && { utm_medium: lead.utm.medium }),
      ...(lead.utm?.term && { utm_term: lead.utm.term }),
      ...(lead.utm?.content && { utm_content: lead.utm.content }),
      ...(lead.enrichment?.person?.jobTitle && { jobtitle: lead.enrichment.person.jobTitle }),
      ...(lead.enrichment?.company?.industry && { industry: lead.enrichment.company.industry }),
    },
  };

  try {
    const response = await fetch('https://api.hubapi.com/crm/v3/objects/contacts', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${hubspotApiKey}`,
      },
      body: JSON.stringify(contactData),
    });

    if (!response.ok) {
      console.error('HubSpot submission failed:', response.status, await response.text());
      return false;
    }

    console.log('✅ Lead sent to HubSpot');
    return true;
  } catch (error) {
    console.error('Failed to send to HubSpot:', error);
    return false;
  }
}

/**
 * Send a thoughtful auto-reply to the lead's email address.
 * Only fires for sources we explicitly opt-in (avoids surprise emails on the
 * legacy /contact form). Tailors the body to the chosen "interest" if present.
 */
const AUTO_REPLY_SOURCES = new Set([
  'lets_connect',
  'lets_connect_form',
  'lets_connect_page',
  'dog_show_booth',
  'launch_waitlist',
]);

interface InterestFollowUp {
  headline: string;
  body: string;
  nextSteps: { label: string; url: string }[];
}

export const INTEREST_FOLLOWUPS:Record<string, InterestFollowUp> = {
  manage_breeding: {
    headline: 'Running a breeding operation',
    body: "We built BreederHQ for the day-to-day reality of managing a serious breeding program: heat cycles, pedigrees, health records, contracts, waitlists, and everything in between. While we get back to you, feel free to poke around the workflows below.",
    nextSteps: [
      { label: 'See all workflows', url: 'https://breederhq.com/workflows' },
      { label: 'Pricing', url: 'https://breederhq.com/pricing' },
      { label: "Apply To The Founders' Program", url: 'https://breederhq.com/pricing#apply' },
    ],
  },
  offer_services: {
    headline: 'Offering services to breeders',
    body: "BreederHQ has a growing marketplace where vets, farriers, trainers, transporters, photographers, and other professionals connect with serious breeders. We'd love to learn more about what you do and see if there's a good fit.",
    nextSteps: [
      { label: 'For service providers', url: 'https://breederhq.com/for-providers' },
      { label: 'Browse service categories', url: 'https://breederhq.com/services' },
    ],
  },
  org_membership: {
    headline: 'Helping your organization or club',
    body: "Breed clubs, registries, and breed associations have unique needs around membership, records, events, and verification. We're actively building tooling for organizations like yours and would love to compare notes.",
    nextSteps: [
      { label: 'For breed clubs', url: 'https://breederhq.com/for-breed-clubs' },
      { label: 'Identity & credentials', url: 'https://breederhq.com/trust' },
    ],
  },
  find_breeder: {
    headline: 'Finding a breeder or available animal',
    body: "The BreederHQ marketplace connects you with breeders across nine species. While we follow up personally, you're welcome to start browsing.",
    nextSteps: [
      { label: 'Find breeders', url: 'https://breederhq.com/find-breeders' },
      { label: 'For buyers', url: 'https://breederhq.com/buyers' },
    ],
  },
  list_animals: {
    headline: 'Listing animals for sale',
    body: "BreederHQ gives you a public storefront, waitlists, applications, and contracts that all stay connected to your breeding records. No spreadsheets, no double-entry.",
    nextSteps: [
      { label: 'See the breeder workflows', url: 'https://breederhq.com/workflows' },
      { label: 'Pricing', url: 'https://breederhq.com/pricing' },
      { label: "Apply To The Founders' Program", url: 'https://breederhq.com/pricing#apply' },
    ],
  },
  genetic_health: {
    headline: 'Genetic testing & health records',
    body: "We sync OFA, track CHIC readiness, store lab results, and surface what's missing before you breed. It's one of the parts of the platform we're proudest of.",
    nextSteps: [
      { label: 'Genetics & health testing', url: 'https://breederhq.com/workflows/genetics-and-health-testing' },
      { label: 'Identity & credentials', url: 'https://breederhq.com/trust' },
    ],
  },
  just_browsing: {
    headline: 'Just looking around',
    body: "No pressure at all. Here are a few good places to start if you want to get a feel for what BreederHQ is.",
    nextSteps: [
      { label: 'About BreederHQ', url: 'https://breederhq.com/about' },
      { label: 'All workflows', url: 'https://breederhq.com/workflows' },
      { label: 'Free tools', url: 'https://breederhq.com/tools' },
    ],
  },
};

const DOG_SHOW_FOLLOWUP: InterestFollowUp = {
  headline: 'Thanks for signing up at the booth',
  body: "We're so glad you stopped by. We'll be in touch personally to get you set up. In the meantime, feel free to reach out to Aaron or Carie directly at any time.",
  nextSteps: [
    { label: 'aaron@breederhq.com', url: 'mailto:aaron@breederhq.com' },
    { label: 'carie@breederhq.com', url: 'mailto:carie@breederhq.com' },
  ],
};

/** The page an applicant returns to from her emails to pick an intro call time. */
const INTRO_CALL_PAGE_URL = 'https://breederhq.com/founders/intro-call';

/**
 * The link to the intro-call page for one application:
 * `https://breederhq.com/founders/intro-call?k=<key>&by=<YYYY-MM-DD>&ref=breeder`.
 *
 * `k` is the submission key (URL-encoded) that ties a booking made from the
 * page to the application. `by` is the last day of the hold and `ref=breeder`
 * marks an applicant another breeder sent; both are optional and the page only
 * displays them. Without a key the link is the bare page, whatever else is
 * given: the page then offers the calendar with nothing recorded against an
 * application. The platform builds the identical string for its own emails
 * (`foundersIntroCallPageUrl` in the API), and both repos assert the same
 * literal in their tests.
 */
export function foundersIntroCallPageUrl(options: {
  submissionKey?: string;
  holdDate?: string | null;
  referredByBreeder?: boolean;
}): string {
  if (!options.submissionKey) return INTRO_CALL_PAGE_URL;
  const query = [`k=${encodeURIComponent(options.submissionKey)}`];
  if (isHoldDate(options.holdDate)) query.push(`by=${options.holdDate}`);
  if (options.referredByBreeder) query.push('ref=breeder');
  return `${INTRO_CALL_PAGE_URL}?${query.join('&')}`;
}

/**
 * The last day an application is held: Chicago's calendar day of the
 * submission plus 14, the same rule the platform and the booking screen use.
 * The submission time is the one /api/contact stamped on the lead; a missing or
 * unreadable one falls back to now.
 */
function holdDateOf(lead: EnrichedLead): string {
  const stamped = lead.metadata?.timestamp ? new Date(lead.metadata.timestamp) : new Date();
  return holdUntilDate(Number.isNaN(stamped.getTime()) ? new Date() : stamped);
}

/**
 * The Founders' Program application reply.
 *
 * Deliberately personal: no header image, no logo, two real names, one button.
 * A branded layout reads as marketing, which is what lands in a Promotions
 * tab, and this is the first note of a relationship that continues one to one.
 * Its one job is the next step: picking an intro call time, through the
 * intro-call page's link that carries this application's submission key. It
 * also states the hold (what the applicant must do and by when) and points to
 * the walkthrough video, so she can decide the hour is worth her time before
 * she takes a slot.
 *
 * The HTML and text parts carry the same words, the same signature and the
 * same link.
 */
function buildWaitlistReply(lead: EnrichedLead): { subject: string; html: string; text: string } {
  const first = (lead.name || '').trim().split(/\s+/)[0] || '';
  const holdDate = holdDateOf(lead);
  const referredByBreeder = lead.referral_source === 'another_breeder';
  const pageUrl = foundersIntroCallPageUrl({
    submissionKey: lead.submission_key,
    holdDate,
    referredByBreeder,
  });
  const holdLong = formatHoldDate(holdDate) ?? holdDate;
  const holdShort = formatHoldMonthDay(holdDate) ?? holdDate;

  const holdLine = `We hold your application until ${holdLong}. If you have not attended an intro call by then, it closes.`;
  const videoLead =
    'Before your call, watch Aaron and Carie walk through BreederHQ in under two minutes:';
  const referralLine =
    'Before your call, message the breeder who told you about BreederHQ and ask them why an hour with us is worth your time.';
  const referralTail = "They'll tell you better than we can.";

  const paragraphs: { html: string; text: string }[] = [
    {
      html: `Hi ${escapeHtml(first || 'there')},`,
      text: `Hi ${first || 'there'},`,
    },
    {
      html: 'Thanks for applying to the BreederHQ Founders&#39; Program. We read every application ourselves.',
      text: "Thanks for applying to the BreederHQ Founders' Program. We read every application ourselves.",
    },
    {
      html: 'The next step is a 60-minute live Zoom intro call with the two of us. If you already picked a time on our website, you are all set.',
      text: 'The next step is a 60-minute live Zoom intro call with the two of us. If you already picked a time on our website, you are all set.',
    },
    {
      html: 'If you have not picked a time yet, choose one here:',
      text: 'If you have not picked a time yet, choose one here:',
    },
    {
      html: `<a href="${escapeHtml(pageUrl)}" style="display:inline-block;padding:12px 22px;border-radius:8px;background-color:#d9650d;color:#ffffff;font-weight:600;text-decoration:none;">Pick My Intro Call Time</a>`,
      text: `Pick My Intro Call Time:\n${pageUrl}`,
    },
    {
      html: `<strong>${escapeHtml(holdLine)}</strong>`,
      text: holdLine,
    },
    {
      html: `${videoLead} <a href="${INTRO_CALL_VIDEO_PAGE_URL}" style="color:#1d4ed8;">${INTRO_CALL_VIDEO_PAGE_URL}</a>`,
      text: `${videoLead} ${INTRO_CALL_VIDEO_PAGE_URL}`,
    },
    ...(referredByBreeder
      ? [
          {
            html: `<strong>${escapeHtml(referralLine)}</strong> ${escapeHtml(referralTail)}`,
            text: `${referralLine} ${referralTail}`,
          },
        ]
      : []),
    {
      html: 'Questions? Email <a href="mailto:support@breederhq.com" style="color:#1d4ed8;">support@breederhq.com</a>.',
      text: 'Questions? Email support@breederhq.com.',
    },
    {
      html: 'Aaron and Carie<br /><span style="color:#6b7280;">Founders, BreederHQ</span>',
      text: 'Aaron and Carie\nFounders, BreederHQ',
    },
  ];

  const subject = first
    ? `Pick your intro call time by ${holdShort}, ${first}`
    : `Pick your intro call time by ${holdShort}`;

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:16px;background-color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;font-size:15px;line-height:1.6;color:#1f2937;">
${paragraphs.map((p) => `  <p style="margin:0 0 14px;">${p.html}</p>`).join('\n')}
</body>
</html>`;

  const text = paragraphs.map((p) => p.text).join('\n\n');

  return { subject, html, text };
}

const DEFAULT_FOLLOWUP: InterestFollowUp = {
  headline: 'Thanks for reaching out',
  body: "We received your note and a real person will read it. While you wait, feel free to look around.",
  nextSteps: [
    { label: 'See all workflows', url: 'https://breederhq.com/workflows' },
    { label: 'Browse the marketplace', url: 'https://breederhq.com/find-breeders' },
    { label: 'About BreederHQ', url: 'https://breederhq.com/about' },
  ],
};

/** What one platform call needs: the API base URL and the shared lead secret. */
export interface PlatformConfig {
  apiUrl: string;
  secret: string;
  timeoutMs?: number;
}

/** One line for the applicant's Founders timeline. */
export interface ApplicantEmailLogEntry {
  submissionKey: string;
  kind: 'application_confirmation';
  subject: string;
  status: 'sent' | 'failed';
}

/**
 * The email-log call waits at most this long. It runs after the applicant's
 * confirmation and before /api/contact answers, so its bound is the most it
 * can add to the applicant's wait.
 */
const EMAIL_LOG_TIMEOUT_MS = 2000;

/**
 * Record an email sent to an applicant on their Founders timeline.
 *
 * Never throws and never reports failure: the timeline line is a convenience
 * for whoever reads the timeline, and the applicant's response must not wait on
 * it past its bound or fail because of it. A 404 is an API that predates the
 * endpoint, which is expected while www ships ahead of the API.
 */
export async function postApplicantEmailLog(entry: ApplicantEmailLogEntry, config: PlatformConfig): Promise<void> {
  try {
    const response = await fetch(`${config.apiUrl}/marketing-leads/email-log`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-bhq-lead-secret': config.secret,
      },
      signal: AbortSignal.timeout(config.timeoutMs ?? EMAIL_LOG_TIMEOUT_MS),
      body: JSON.stringify(entry),
    });

    if (response.status === 404) {
      console.log('Platform email log endpoint not available, skipping');
      return;
    }
    if (!response.ok) {
      console.error(`Platform email log failed: ${response.status}`);
      return;
    }
    console.log('✅ Applicant email recorded on the platform timeline');
  } catch (error) {
    console.error('Failed to record applicant email on the platform:', error);
  }
}

/**
 * What the platform said to a tour-focus answer. Only a 2xx, a 400 and a 404
 * mean anything to the page; every other result, a timeout and a network error
 * included, is the same `failed`.
 */
export type TourFocusOutcome = 'ok' | 'invalid' | 'not_found' | 'failed';

/** The tour-focus call waits at most this long, so a stalled API cannot hold the visitor. */
const TOUR_FOCUS_TIMEOUT_MS = 5000;

/**
 * Relay an applicant's answer to the booking page's "one thing" question.
 *
 * Never throws. The answer is the applicant's own words and is never logged,
 * on success or failure: only the status code is.
 */
export async function postTourFocus(
  entry: { submissionKey: string; answer: string },
  config: PlatformConfig
): Promise<TourFocusOutcome> {
  try {
    const response = await fetch(`${config.apiUrl}/marketing-leads/tour-focus`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-bhq-lead-secret': config.secret,
      },
      signal: AbortSignal.timeout(config.timeoutMs ?? TOUR_FOCUS_TIMEOUT_MS),
      body: JSON.stringify({ submissionKey: entry.submissionKey, answer: entry.answer }),
    });

    if (response.ok) return 'ok';
    if (response.status === 400) return 'invalid';
    if (response.status === 404) {
      // An API that predates the endpoint answers the same way, which is
      // expected while www ships ahead of the API.
      console.log('Platform tour focus endpoint answered not found');
      return 'not_found';
    }
    console.error(`Platform tour focus failed: ${response.status}`);
    return 'failed';
  } catch {
    console.error('Platform tour focus request failed');
    return 'failed';
  }
}

/**
 * Send the Founders' Program application confirmation, then record it on the
 * applicant's timeline when `platform` is given.
 *
 * The timeline line states only what Resend answered: a 2xx is `sent` and a 4xx
 * is `failed`. A 5xx or a network error is not a definite answer (the message
 * may have gone out), so nothing is recorded rather than something that may be
 * untrue.
 */
export async function sendWaitlistConfirmation(
  lead: EnrichedLead,
  config: { resendApiKey: string; platform?: PlatformConfig }
): Promise<boolean> {
  const reply = buildWaitlistReply(lead);
  const outcome = await deliverAutoReply(config.resendApiKey, lead.email, {
    // A person's name on the From line: this is a note from two people,
    // not a system notice. Replies land in the support inbox.
    from: 'Aaron and Carie at BreederHQ <hello@mail.breederhq.com>',
    replyTo: 'support@breederhq.com',
    ...reply,
  });

  if (config.platform && lead.submission_key && (outcome === 'sent' || outcome === 'rejected')) {
    await postApplicantEmailLog(
      {
        submissionKey: lead.submission_key,
        kind: 'application_confirmation',
        subject: reply.subject,
        status: outcome === 'sent' ? 'sent' : 'failed',
      },
      config.platform
    );
  }

  return outcome === 'sent';
}

/**
 * @param options.platformRecorded whether the platform recorded this
 *   submission. The confirmation is logged on the timeline only then: the log
 *   is keyed by the submission, and an unrecorded one has nothing to attach to.
 */
export async function sendAutoReplyToLead(
  lead: EnrichedLead,
  options: { platformRecorded?: boolean } = {}
): Promise<boolean> {
  const resendApiKey = import.meta.env.RESEND_API_KEY;

  if (!resendApiKey) {
    console.log('⚠️ Resend not configured, skipping auto-reply');
    return false;
  }

  if (!lead.source || !AUTO_REPLY_SOURCES.has(lead.source)) {
    return false;
  }

  if (lead.source === 'launch_waitlist') {
    const apiUrl = import.meta.env.PLATFORM_API_URL;
    const secret = import.meta.env.MARKETING_LEAD_SECRET;
    return sendWaitlistConfirmation(lead, {
      resendApiKey,
      platform: options.platformRecorded && apiUrl && secret ? { apiUrl, secret } : undefined,
    });
  }

  // Build the picked-interest list (canonical order from input)
  const pickedKeys = lead.interests && lead.interests.length > 0
    ? lead.interests
    : lead.interest ? [lead.interest] : [];
  const primaryKey = pickedKeys[0];
  const secondaryKeys = pickedKeys.slice(1);

  // Source-specific replies win over interest-derived ones. (The waitlist,
  // which sends a species in `interest`, has its own reply above.)
  const followUp = lead.source === 'dog_show_booth'
    ? DOG_SHOW_FOLLOWUP
    : (primaryKey && INTEREST_FOLLOWUPS[primaryKey]) || DEFAULT_FOLLOWUP;
  const firstName = (lead.name || '').split(' ')[0] || 'there';

  // De-dupe next-step links across primary + secondary follow-ups
  const seenUrls = new Set<string>();
  const allNextSteps: { label: string; url: string }[] = [];
  for (const step of followUp.nextSteps) {
    if (!seenUrls.has(step.url)) {
      seenUrls.add(step.url);
      allNextSteps.push(step);
    }
  }
  for (const key of secondaryKeys) {
    const fu = INTEREST_FOLLOWUPS[key];
    if (!fu) continue;
    for (const step of fu.nextSteps) {
      if (!seenUrls.has(step.url)) {
        seenUrls.add(step.url);
        allNextSteps.push(step);
      }
    }
  }
  // Cap at 8 buttons to keep the email visually tidy
  const linksToRender = allNextSteps.slice(0, 8);

  const linksHtml = linksToRender
    .map(
      (s) =>
        `<a href="${s.url}" style="display:inline-block;margin:4px 8px 4px 0;padding:10px 16px;background-color:#ffffff;border:1px solid #e5e7eb;border-radius:8px;color:#1f2937;text-decoration:none;font-weight:500;font-size:14px;">${s.label}</a>`
    )
    .join('');

  const secondaryHeadlinesHtml = secondaryKeys
    .map((k) => INTEREST_FOLLOWUPS[k]?.headline)
    .filter((h): h is string => !!h)
    .map((h) => `<li style="margin:2px 0;">${h}</li>`)
    .join('');

  const secondaryBlockHtml = secondaryHeadlinesHtml
    ? `<p style="margin:14px 0 4px;font-size:13px;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;color:hsl(24,95%,40%);">Also interested in</p>
                <ul style="margin:0;padding-left:20px;font-size:15px;color:#374151;">${secondaryHeadlinesHtml}</ul>`
    : '';

  const secondaryTextLines = secondaryKeys
    .map((k) => INTEREST_FOLLOWUPS[k]?.headline)
    .filter((h): h is string => !!h);

  const emailHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Thanks for connecting with BreederHQ</title>
</head>
<body style="margin:0;padding:0;background-color:#f9fafb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;color:#1f2937;line-height:1.6;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f9fafb;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background-color:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.05);">
          <tr>
            <td style="background:linear-gradient(135deg,hsl(24,95%,53%) 0%,hsl(24,95%,45%) 100%);padding:28px 32px;text-align:center;">
              <img src="https://breederhq.com/logo.png" alt="BreederHQ" width="160" style="display:block;margin:0 auto;height:auto;" />
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <h2 style="margin:0 0 12px;font-size:20px;font-weight:600;color:#111827;">Hi ${escapeHtml(firstName)},</h2>
              <p style="margin:0 0 16px;font-size:16px;color:#374151;">
                Thanks for reaching out through BreederHQ. We got it, and a real person (not a bot) will read it and respond, usually within one business day.
              </p>
              <div style="margin:24px 0;padding:20px;background-color:#fff7ed;border-left:4px solid hsl(24,95%,53%);border-radius:6px;">
                <p style="margin:0 0 8px;font-size:13px;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;color:hsl(24,95%,40%);">${lead.source === 'dog_show_booth' ? 'BreederHQ Promo Offer' : "You told us you're interested in"}</p>
                <p style="margin:0;font-size:17px;font-weight:600;color:#111827;">${followUp.headline}</p>
                <p style="margin:12px 0 0;font-size:15px;color:#374151;">${followUp.body}</p>
                ${secondaryBlockHtml}
              </div>
              <h3 style="margin:24px 0 12px;font-size:15px;font-weight:600;color:#111827;">A few good places to start</h3>
              <div style="margin:0 0 8px;">${linksHtml}</div>
              <p style="margin:32px 0 0;font-size:15px;color:#374151;">
                If you have anything else you'd like to share before we get back to you, just reply to this email. It goes straight to our inbox.
              </p>
              <p style="margin:16px 0 0;font-size:15px;color:#374151;">
                Talk soon,<br />
                <strong>The BreederHQ Team</strong>
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 32px;background-color:#f9fafb;border-top:1px solid #e5e7eb;text-align:center;">
              <p style="margin:0;font-size:12px;color:#6b7280;">
                BreederHQ &middot; <a href="https://breederhq.com" style="color:#6b7280;text-decoration:underline;">breederhq.com</a> &middot; <a href="mailto:info@breederhq.com" style="color:#6b7280;text-decoration:underline;">info@breederhq.com</a>
              </p>
              <p style="margin:8px 0 0;font-size:11px;color:#9ca3af;">
                You're receiving this because you submitted the Let's Connect form on breederhq.com. If this wasn't you, just ignore it. We won't add you to any list.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const emailText = `Hi ${firstName},

Thanks for reaching out through BreederHQ. We got your note, and a real person will read it and respond, usually within one business day.

You told us you're interested in: ${followUp.headline}
${followUp.body}
${secondaryTextLines.length > 0 ? `\nAlso interested in:\n${secondaryTextLines.map((h) => `- ${h}`).join('\n')}\n` : ''}
A few good places to start:
${linksToRender.map((s) => `- ${s.label}: ${s.url}`).join('\n')}

If you have anything else to share, just reply to this email.

Talk soon,
The BreederHQ Team

---
BreederHQ - https://breederhq.com - info@breederhq.com`;

  const outcome = await deliverAutoReply(resendApiKey, lead.email, {
    from: 'BreederHQ <hello@mail.breederhq.com>',
    // Booth signups were met by a person, so a reply lands with a person.
    replyTo: lead.source === 'dog_show_booth' ? 'aaron@breederhq.com' : 'info@breederhq.com',
    subject: lead.source === 'dog_show_booth'
      ? `Thanks for stopping by, ${firstName}. We'll be in touch soon.`
      : `Thanks for connecting, ${firstName}. We got your note.`,
    html: emailHtml,
    text: emailText,
  });
  return outcome === 'sent';
}

/**
 * Resend's answer to one auto-reply: `sent` (2xx), `rejected` (4xx, definitely
 * not sent), or `unknown` (a 5xx or no answer at all, so it may have gone out).
 */
type AutoReplyOutcome = 'sent' | 'rejected' | 'unknown';

/** Send one auto-reply through Resend. Never throws: a failed reply is logged and reported by its outcome. */
async function deliverAutoReply(
  resendApiKey: string,
  to: string,
  message: { from: string; replyTo: string; subject: string; html: string; text: string }
): Promise<AutoReplyOutcome> {
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${resendApiKey}`,
      },
      body: JSON.stringify({
        from: message.from,
        to,
        reply_to: message.replyTo,
        subject: message.subject,
        html: message.html,
        text: message.text,
      }),
    });

    if (!response.ok) {
      // Decided from the status before the body is read, so an unreadable
      // body cannot turn a definite refusal into an unknown outcome.
      const outcome: AutoReplyOutcome = response.status >= 400 && response.status < 500 ? 'rejected' : 'unknown';
      console.error('Auto-reply email failed:', response.status, await response.text().catch(() => ''));
      return outcome;
    }

    console.log('✅ Auto-reply sent to lead:', to);
    return 'sent';
  } catch (error) {
    console.error('Failed to send auto-reply:', error);
    return 'unknown';
  }
}

/**
 * Send lead to Zapier webhook
 */
export async function sendToZapier(lead: EnrichedLead): Promise<boolean> {
  const zapierWebhookUrl = import.meta.env.ZAPIER_WEBHOOK_URL;

  if (!zapierWebhookUrl) {
    console.log('⚠️ Zapier webhook not configured, skipping');
    return false;
  }

  try {
    const response = await fetch(zapierWebhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...lead,
        timestamp: lead.metadata?.timestamp || new Date().toISOString(),
      }),
    });

    if (!response.ok) {
      console.error('Zapier webhook failed:', response.status, await response.text());
      return false;
    }

    console.log('✅ Lead sent to Zapier');
    return true;
  } catch (error) {
    console.error('Failed to send to Zapier:', error);
    return false;
  }
}

/**
 * The four values the platform's CHECK constraint accepts. A value outside this
 * set is rejected by the API with a 400, so it is resolved here rather than
 * sent and refused.
 */
const PLATFORM_SOURCES = new Set([
  'launch_waitlist',
  'lets_connect',
  'breed_club_landing',
  'website_form',
  // Added by 20260825145832_add_trade_show_lead_source: a lead met in person
  // did not fill in a form, and recording that as 'launch_waitlist' would
  // assert something untrue.
  'trade_show',
]);

/**
 * What the FORMS actually send, mapped onto those four.
 *
 * The site's own source values are finer-grained than the platform's on
 * purpose: `contact_page` and `support_page` tell the Slack notification which
 * page someone was on, which is useful to whoever answers it. The database
 * records how we MET them, and all three of those are the same answer.
 *
 * Without this map every one of them was rejected. `ContactForm.astro` defaults
 * to `contact_form` and only one of its four call sites passes `lets_connect`,
 * so the "Let's Connect" leads — the ones with a real message attached — would
 * have logged PLATFORM_LEAD_CAPTURE_REJECTED and reached Slack only. That is
 * exactly the silent loss the marker exists to make loud, and it would have
 * been loud in a log nobody was reading yet.
 *
 * Adding a form means adding its value here, NOT widening the database
 * constraint: a new page is a new place we met someone, not a new kind of
 * meeting.
 */
const SOURCE_TO_PLATFORM: Record<string, string> = {
  contact_form: 'lets_connect',
  contact_page: 'lets_connect',
  support_page: 'lets_connect',
  lets_connect_form: 'lets_connect',
  lets_connect_page: 'lets_connect',
  dog_show_booth: 'trade_show',
};

/**
 * Split a referrer into origin and path, discarding the query string.
 *
 * The query is where search terms, session identifiers and one-time tokens
 * live. Attribution needs the page, not the parameters, so the parameters are
 * never sent and cannot be stored.
 */
function splitReferrer(referrer?: string): { origin?: string; path?: string } {
  if (!referrer) return {};
  try {
    const u = new URL(referrer);
    return { origin: u.origin, path: u.pathname };
  } catch {
    // A malformed referrer is not worth failing a lead over.
    return {};
  }
}

/**
 * Take the first hop off an x-forwarded-for chain, which accumulates one
 * address per proxy. Only the first is the client.
 *
 * Deliberately does NOT judge whether the result is a valid address. An earlier
 * version did, and the check was wrong: permissive enough to accept real IPv6,
 * it also accepted "::::". Validity is decided by PostgreSQL's own parser at
 * the insert, which cannot disagree with itself; a second opinion here would
 * only add a way to be wrong.
 */
function firstForwardedHop(raw?: string): string | undefined {
  if (!raw) return undefined;
  const first = raw.split(',')[0]?.trim();
  return first || undefined;
}

/**
 * Record the lead in the BreederHQ platform database.
 *
 * This is the only channel that produces a queryable, durable record; the other
 * five are notifications. It is deliberately NOT a gate: a failure here still
 * leaves the applicant captured in Slack and email, and refusing a real
 * applicant over a transient database problem is the worse outcome.
 *
 * Its answer also carries the applicant's tour status for a launch_waitlist
 * submission, which the New Lead alert reports.
 */
export async function sendToPlatform(lead: EnrichedLead): Promise<PlatformResult> {
  const apiUrl = import.meta.env.PLATFORM_API_URL;
  const secret = import.meta.env.MARKETING_LEAD_SECRET;

  if (!apiUrl || !secret) {
    console.log('⚠️ Platform lead capture not configured, skipping');
    return { ok: false };
  }

  return postLeadToPlatform(lead, { apiUrl, secret });
}

/** The platform insert itself, with its configuration passed in. Never throws. */
export async function postLeadToPlatform(lead: EnrichedLead, config: PlatformConfig): Promise<PlatformResult> {
  const { apiUrl, secret } = config;

  // Resolved through the map first: the site's source values are finer-grained
  // than the database's, and several of them mean the same thing to it.
  const rawSource = lead.source || 'website_form';
  const source = SOURCE_TO_PLATFORM[rawSource] ?? rawSource;
  if (!PLATFORM_SOURCES.has(source)) {
    console.error(
      `❌ PLATFORM_LEAD_CAPTURE_REJECTED: unknown source "${rawSource}" — map it in SOURCE_TO_PLATFORM, or add it to the DB CHECK constraint and PLATFORM_SOURCES together`
    );
    return { ok: false };
  }

  const { origin, path } = splitReferrer(lead.metadata?.referrer);

  try {
    // Bounded so a hanging API cannot stall the applicant's response:
    // processLead awaits this before every other channel, so this bound is
    // added to every response. The same signal bounds reading the body.
    const response = await fetch(`${apiUrl}/marketing-leads`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-bhq-lead-secret': secret,
      },
      signal: AbortSignal.timeout(config.timeoutMs ?? 3000),
      body: JSON.stringify({
        email: lead.email,
        submissionKey: lead.submission_key,
        source,
        name: lead.name,
        company: lead.company,
        phone: lead.phone,
        phoneE164: lead.phone_e164,
        interest: lead.interest,
        message: lead.message,
        utmSource: lead.utm_source,
        utmMedium: lead.utm_medium,
        utmCampaign: lead.utm_campaign,
        utmTerm: lead.utm_term,
        utmContent: lead.utm_content,
        websiteUrl: lead.website_url,
        referralSource: lead.referral_source,
        referralDetail: lead.referral_detail,
        breedingVolume: lead.breeding_volume,
        placementModes: lead.placement_modes,
        recordSources: lead.record_sources,
        websiteOwnership: lead.website_ownership,
        smsConsent: lead.sms_consent,
        smsConsentVersion: lead.sms_consent_version,
        contactPreference: lead.contact_preference,
        country: lead.country,
        startTiming: lead.start_timing,
        partnershipAckVersion: lead.partnership_ack_version,
        referrerOrigin: origin,
        referrerPath: path,
        userAgent: lead.metadata?.userAgent?.slice(0, 512),
        ipAddress: firstForwardedHop(lead.metadata?.ip),
        enrichment: lead.enrichment,
      }),
    });

    if (!response.ok) {
      // A 4xx is a configuration or contract defect that will never self-heal:
      // a wrong secret, a rejected payload, a source the database does not know.
      // It must be loud, because Slack keeps succeeding and the form keeps
      // looking healthy while nothing is being recorded.
      if (response.status >= 400 && response.status < 500) {
        console.error(
          `❌ PLATFORM_LEAD_CAPTURE_MISCONFIGURED: ${response.status} — lead NOT persisted. Check MARKETING_LEAD_SECRET and payload contract.`
        );
      } else {
        console.error(`Platform lead capture failed (transient): ${response.status}`);
      }
      return { ok: false };
    }

    console.log('✅ Lead recorded in platform database');

    // The lead is recorded from here on, so nothing below may report
    // otherwise: an unreadable or unexpected body only leaves `tour` out.
    let tour: TourStatus | undefined;
    try {
      const body: unknown = await response.json();
      tour = parseTourStatus(
        typeof body === 'object' && body !== null ? (body as Record<string, unknown>).tour : undefined
      );
    } catch (error) {
      console.error('Platform lead capture response unreadable; tour status unavailable:', error);
      tour = undefined;
    }
    return tour ? { ok: true, tour } : { ok: true };
  } catch (error) {
    // Timeout and network failures are transient by nature.
    console.error('Failed to record lead in platform:', error);
    return { ok: false };
  }
}

/**
 * Main function to process lead: enrich and distribute to all channels
 */
export async function processLead(
  leadData: LeadData,
  metadata?: {
    ip?: string;
    userAgent?: string;
    referrer?: string;
  },
  /** The clock, injectable so tests do not depend on the real date. */
  now: () => Date = () => new Date()
): Promise<EnrichedLead> {
  // First, before anything is enriched, recorded, emailed or alerted: a
  // Founders' Program application after the cutoff has no side effects at all.
  // Other sources are never affected.
  if (isFoundersApplicationRefused(leadData.source, now())) {
    throw new FoundersProgramClosedError();
  }

  console.log('📥 Processing lead:', leadData.email);

  // Prepare enriched lead object
  const enrichedLead: EnrichedLead = {
    ...leadData,
    utm: {
      source: leadData.utm_source,
      medium: leadData.utm_medium,
      campaign: leadData.utm_campaign,
      term: leadData.utm_term,
      content: leadData.utm_content,
    },
    metadata: {
      ...metadata,
      timestamp: new Date().toISOString(),
    },
  };

  // Step 1: Enrich with Clearbit
  try {
    const clearbitData = await enrichWithClearbit(leadData.email);

    if (clearbitData) {
      enrichedLead.enrichment = {
        person: clearbitData.person ? {
          name: clearbitData.person.name?.fullName,
          jobTitle: clearbitData.person.employment?.title,
          linkedIn: clearbitData.person.linkedin?.handle,
          location: clearbitData.person.location,
        } : undefined,
        company: clearbitData.company ? {
          name: clearbitData.company.name,
          domain: clearbitData.company.domain,
          industry: clearbitData.company.category?.industry,
          employees: clearbitData.company.metrics?.employees,
          location: clearbitData.company.geo
            ? `${clearbitData.company.geo.city || ''}, ${clearbitData.company.geo.state || ''}, ${clearbitData.company.geo.country || ''}`.trim()
            : undefined,
          revenue: clearbitData.company.metrics?.estimatedAnnualRevenue,
        } : undefined,
      };

      console.log('✅ Lead enriched with Clearbit data');
    }
  } catch (error) {
    console.error('Clearbit enrichment error:', error);
    // Continue processing even if enrichment fails
  }

  // Step 2: Record the lead in the platform first. Its answer carries the
  // applicant's tour status, which the New Lead alert reports, and the
  // confirmation email is logged on the timeline only once the submission it
  // belongs to is recorded. Bounded at 3 s inside sendToPlatform.
  let platform: PlatformResult;
  try {
    platform = await sendToPlatform(enrichedLead);
  } catch (error) {
    console.error('Platform lead capture error:', error);
    platform = { ok: false };
  }

  // Step 3: Distribute to the other channels (run in parallel)
  const distributionPromises = [
    sendToSlack(enrichedLead),
    sendToResend(enrichedLead, platform.tour),
    sendToHubSpot(enrichedLead),
    sendToZapier(enrichedLead),
    sendAutoReplyToLead(enrichedLead, { platformRecorded: platform.ok }),
  ];

  const results = await Promise.allSettled(distributionPromises);

  // Log results. The platform counts as one channel, as it did when it ran
  // inside the parallel group.
  const channelCount = results.length + 1;
  const successCount =
    results.filter(r => r.status === 'fulfilled' && r.value === true).length + (platform.ok ? 1 : 0);
  console.log(`✅ Lead distributed to ${successCount}/${channelCount} channels`);

  // A channel returns false when it is simply not configured, so a low count is
  // normal and not an error. Zero is different: nothing recorded the lead
  // anywhere, and reporting success would tell the person their application
  // was received while it was in fact lost. Throwing surfaces it as a failure
  // they can retry.
  if (successCount === 0) {
    throw new Error('Lead was not delivered to any channel');
  }

  return enrichedLead;
}
