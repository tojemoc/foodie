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

export default function DeleteAccountScreen() {
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Text style={styles.title}>Delete your Foodie account</Text>
      <Text style={styles.muted}>Foodie account deletion instructions</Text>

      <Section title="Delete in the app">
        Open Foodie and sign in, then go to Settings → Delete account and confirm deletion. Deletion starts immediately and can continue automatically for a short time while old sign-in cleanup is finished.
      </Section>

      <Section title="If you cannot access the app">
        Email foodie@tjm.sk from the email address registered to your Foodie account with the subject "Delete my Foodie account". This is a request to delete the same account data described below.
      </Section>

      <Section title="Data deleted">
        Deleting your account removes your cloud account, email address and internal account id, sign-in credentials and sessions, personal cloud inventory and deleted-item tombstones, preferences including timezone and email-digest settings, household membership, push subscriptions, and the local account cache on the device used for deletion.
      </Section>

      <Section title="Data that can remain">
        Items already shared with a household can remain visible to remaining household members. If you created that household, its creator field can retain your internal account id until the household is deleted. If you were the last member, the household and its shared inventory are deleted. If the creator deletes a household, each member receives a personal copy of its final inventory before the shared household copy is deleted. Local copies on other devices are not remotely erased; remove them by clearing the app data or deleting the app on those devices. PostHog analytics, session replay, and error diagnostics are pseudonymous device-level data and are not linked to your Foodie account identity, so they are not deleted as account data. Foodie keeps only two deletion-protection markers keyed by the internal account id, userdeletion and userwritefence, for up to 24 hours after successful deletion; they prevent deleted data from being recreated and then expire automatically.
      </Section>

      <View style={styles.section}>
        <Text style={styles.heading}>Privacy policy</Text>
        <ExternalLink href="https://foodie.tjm.sk/privacy">
          Read the Foodie privacy policy
        </ExternalLink>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: spacing.lg, gap: spacing.lg },
  title: { color: colors.text, fontSize: 30, fontWeight: '800' },
  muted: { color: colors.textMuted, fontSize: 14 },
  section: { gap: spacing.sm },
  heading: { color: colors.text, fontSize: 19, fontWeight: '700' },
  body: { color: colors.textMuted, fontSize: 15, lineHeight: 23 },
  link: { color: colors.accent, fontSize: 15, lineHeight: 23, textDecorationLine: 'underline' },
});
