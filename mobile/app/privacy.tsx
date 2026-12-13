import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { colors, spacing } from '../src/theme/colors';

function ExternalLink({ href, children }: { href: string; children: string }) {
  return (
    <Pressable onPress={() => void Linking.openURL(href).catch(() => {})}>
      <Text style={styles.link}>{children}</Text>
    </Pressable>
  );
}

function Section({ title, children }: { title: string; children: string }) {
  return (
    <View style={styles.section}>
      <Text style={styles.heading}>{title}</Text>
      <Text style={styles.body}>{children}</Text>
    </View>
  );
}

export default function PrivacyScreen() {
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Text style={styles.title}>Foodie privacy policy</Text>
      <Text style={styles.muted}>Effective 10 December 2026</Text>

      <Section title="What Foodie stores">
        Guest mode keeps your inventory only on your device. When you sign in, Foodie stores your email address, internal account id, account creation time, inventory items, deleted-item tombstones, household membership, email-digest preference, and timezone so sync and reminders work. Inventory data can include product names, brands, barcodes, notes, quantities, expiry dates, placements, and references to images.
      </Section>

      <Section title="Camera and photos">
        Barcode, produce, and expiry-date photos are processed on your device. Foodie does not upload the photo image files to its server. A scanned barcode is sent to public product databases when you use product lookup.
      </Section>

      <Section title="Service providers">
        Foodie uses Cloudflare to host the sync API and store account data, and Brevo to send magic-link and digest email. Product lookup uses Open Food Facts, Open Products Facts, Open Beauty Facts, and UPCitemdb; those services receive the barcode being looked up and normal network metadata such as your IP address. Store builds use PostHog in the EU for product analytics, session replay, and error tracking. This can include pseudonymous device identifiers, app and device version information, screen interaction events, visible screen content, and crash diagnostics. Session replay masks text inputs and images and does not capture touch coordinates, network telemetry, or logs. Foodie does not sell personal data or use advertising trackers.
      </Section>

      <Section title="Households">
        Household members can see the shared inventory and the other members' usernames and email addresses. Items already shared with a household may remain visible to remaining members after you leave or delete your account. If you created that household, its creator field can retain your internal account id until the household is deleted. If yours is the last membership, the household and its shared inventory are deleted. If the creator deletes a household, each member receives a personal copy of its final inventory before the shared household copy is deleted.
      </Section>

      <Section title="Retention and deletion">
        Account data is kept while your account exists. Tombstone cleanup runs when inventory data is synchronized or written, so deleted-item snapshots are normally removed after about 30 days; inactive accounts can retain them longer until the next sync or write. Deleting your account removes them immediately. You can delete your account in Settings → Delete account. This removes your cloud account, personal inventory, preferences, sign-in credentials, push subscriptions, and local account cache on the device used for deletion. You can also contact foodie@tjm.sk with privacy questions.
      </Section>

      <View style={styles.section}>
        <Text style={styles.heading}>Account deletion</Text>
        <ExternalLink href="https://foodie.tjm.sk/delete-account">
          Read account deletion instructions
        </ExternalLink>
      </View>

      <Section title="Your choices">
        You can use guest mode without an account, deny camera permission and still enter items manually, turn local expiry notifications off, and opt in or out of the email digest. Denying permission can make scanning and reminders unavailable, but manual tracking remains available.
      </Section>

      <View style={styles.section}>
        <Text style={styles.heading}>Product data attribution</Text>
        <Text style={styles.body}>
          Product information may come from Open Food Facts, Open Products Facts, Open Beauty Facts, and UPCitemdb. The Open Facts databases are available under the Open Database License, individual contents under the Database Contents License, and product images from their contributors under the Creative Commons Attribution ShareAlike license.
        </Text>
        <ExternalLink href="https://world.openfoodfacts.org/terms-of-use">
          Open Food Facts terms and licenses
        </ExternalLink>
        <ExternalLink href="https://www.upcitemdb.com/terms">
          UPCitemdb API terms
        </ExternalLink>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: spacing.lg, paddingBottom: 48, gap: spacing.md, maxWidth: 760 },
  title: { color: colors.text, fontSize: 30, fontWeight: '900' },
  muted: { color: colors.textMuted },
  section: { gap: spacing.sm },
  heading: { color: colors.accent, fontSize: 17, fontWeight: '800' },
  body: { color: colors.text, lineHeight: 22 },
  link: { color: colors.accent, fontWeight: '700', lineHeight: 24 },
});
