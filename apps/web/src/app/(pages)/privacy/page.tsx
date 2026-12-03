import type { Metadata } from 'next';
import Link from 'next/link';
import { PageTitle } from '@/components/PageTitle';
import { site } from '@/config/site';

export const metadata: Metadata = { title: 'Privacy · Loopfield', alternates: { canonical: '/privacy' } };

/**
 * A plain-language summary of what the app and this site do today, taken from the app's code and permission texts.
 * The reviewed policy replaces it before launch; the app's consent version is still a pilot draft.
 */
export default function PrivacyPage() {
  return (
    <article>
      <PageTitle
        kicker="Privacy"
        title="Your run stays yours."
        lead="Other runners see the ground you claim and the results you choose to share, never your raw GPS trace. Your health data stays on your phone unless you put your average heart rate in a story."
        updated="Pilot draft, December 2026. The reviewed privacy policy will replace this page before launch."
      />
      <div className="doc mt-12">
        <h2>Location</h2>
        <ul>
          <li>Loopfield uses your location only to record runs you start. Background location keeps a run you started recording while your screen is locked, and recording stops when you finish.</li>
          <li>Territory and route results use only the competitive part of a run that you explicitly start.</li>
          <li>Raw traces are never shown to other runners. Shared runs are trimmed at the start and finish, protected areas you set are left out, and runs are published after a delay so nobody can follow you live.</li>
        </ul>

        <h2>Health and motion</h2>
        <ul>
          <li>Connecting Apple Health or Health Connect is optional. Readings power a private dashboard on your phone and are never uploaded or shared, with one exception you choose: a story can show the average heart rate of one of your runs, drawn into its picture. It is never stored or sent anywhere as a number.</li>
          <li>Disconnecting, signing out or deleting your account clears the app’s copy of your health readings. Records in Apple Health or Health Connect are never deleted by Loopfield.</li>
          <li>During a run you start, your step count is checked on your phone to tell running from cycling. Steps are never uploaded; only a yes or no is sent with the run.</li>
          <li>Saving runs to Apple Health or Health Connect is a separate choice you can turn on.</li>
        </ul>

        <h2>Photos and posts</h2>
        <p>Location data is removed from a photo before it uploads. You choose who sees each run and post. Posts in a public group can be seen by anyone signed in to Loopfield; posts in a private group only by its members.</p>

        <h2>Stories</h2>
        <ul>
          <li>Stories are posted only by hand: a photo, with a run sticker and a caption if you add them. Your followers, or only the people on your list, see a story for a day; then its picture is deleted.</li>
          <li>You see who viewed your story; nobody else does. People you block never see your stories, and stories never appear in search or on public pages.</li>
          <li>A run sticker shows your route with the first and last 200 m and your protected areas left out, and your average heart rate only if you switch it on for that story.</li>
          <li>Replies to a story arrive in its author’s messages. A reply from someone who can’t message them arrives as a request they can accept, delete or block.</li>
          <li>If someone reports a story, its picture is kept with the report until 90 days after the report is closed.</li>
        </ul>

        <h2>Analytics</h2>
        <ul>
          <li>
            <strong>In the app:</strong> only if you opt in. Events come from a fixed list with coarse values. No raw GPS, health readings, message text or other free text is
            ever sent.
          </li>
          <li>
            <strong>On this website:</strong> PostHog (EU) in cookieless mode. Nothing is stored in your browser, there is no session recording, and only a short list of
            events is counted, such as which section was viewed and which store button was tapped.
          </li>
          <li>
            <strong>Vercel, which hosts this website:</strong> Web Analytics counts page views without cookies, telling visitors apart only by an anonymous ID that
            resets every day, so nobody can be followed across days or sites. Speed Insights measures how quickly pages load. Both receive the page address without its
            query (campaign tags aside), with details such as the referring site, rough location, browser and device type.
          </li>
        </ul>

        <h2>The waitlist</h2>
        <p>
          If you join the waitlist, we keep only your email address, so we can tell you when Loopfield launches. Nothing is
          kept until you tap the link in the confirmation email. The list is held with our email provider, Resend, and every email has an unsubscribe link.
        </p>

        <h2>Deleting your account</h2>
        <p>
          In the app, go to Settings, then Account and data, then Delete account. You can also ask on the <Link href="/delete-account">account deletion page</Link>.
        </p>

        <h2>Contact</h2>
        <p>
          Questions about privacy: <a href={`mailto:${site.supportEmail}`}>{site.supportEmail}</a>. Loopfield is published by {site.publisher}.
        </p>
      </div>
    </article>
  );
}
