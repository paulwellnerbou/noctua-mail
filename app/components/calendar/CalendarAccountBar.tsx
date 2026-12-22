"use client";

import { Flex, Switch, Text } from "@radix-ui/themes";
import {
  calendarAccountColorClass,
  calendarAccountLabel,
  type CalendarAccount
} from "./calendarAccounts";
import styles from "./CalendarAccountBar.module.css";

type Props = {
  accounts: CalendarAccount[];
  showAllAccounts: boolean;
  onShowAllAccountsChange: (showAllAccounts: boolean) => void;
};

/**
 * Switches the calendar between the active account and all accounts, and names
 * the account behind each event marker while all are shown.
 */
export default function CalendarAccountBar({
  accounts,
  showAllAccounts,
  onShowAllAccountsChange
}: Props) {
  return (
    <div className={styles.bar}>
      <Text as="label" size="1">
        <Flex align="center" gap="2">
          <Switch size="1" checked={showAllAccounts} onCheckedChange={onShowAllAccountsChange} />
          All accounts
        </Flex>
      </Text>
      {showAllAccounts && (
        <ul className={styles.legend} aria-label="Accounts shown">
          {accounts.map((account) => (
            <li
              key={account.id}
              className={`${styles.account} ${calendarAccountColorClass(accounts, account.id)}`}
              title={account.name}
            >
              <span className={styles.swatch} aria-hidden />
              <span className={styles.label}>{calendarAccountLabel(account)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
