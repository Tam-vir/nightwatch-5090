/**
 * Two phrasings for every keyword. The first is the plainest reading of the
 * table's row, the second the way the desk would say it in a sentence.
 */
export const PARAPHRASES: Record<string, string[]> = {
  // --- features: counts -----------------------------------------------------
  "f.out_cnt_60m": [
    "the number of outgoing payments from the same account in the 60 minutes before this one is 3 or more",
    "the count of outgoing transactions from the same account in the 60 minutes before this one is 3 or more",
  ],
  "f.out_count_10m": [
    "the number of outgoing payments from the same account in the 10 minutes before this one is 3 or more",
    "the count of outgoing transactions from the same account in the 10 minutes before this one is 3 or more",
  ],
  "f.out_count_15m": [
    "the number of outgoing payments from the same account in the 15 minutes before this one is 3 or more",
    "the count of outgoing transactions from the same account in the 15 minutes before this one is 3 or more",
  ],
  "f.out_count_20m": [
    "the number of outgoing payments from the same account in the 20 minutes before this one is 3 or more",
    "the count of outgoing transactions from the same account in the 20 minutes before this one is 3 or more",
  ],
  "f.out_count_25m": [
    "the number of outgoing payments from the same account in the 25 minutes before this one is 3 or more",
    "the count of outgoing transactions from the same account in the 25 minutes before this one is 3 or more",
  ],
  "f.out_count_30m": [
    "the number of outgoing payments from the same account in the 30 minutes before this one is 3 or more",
    "the count of outgoing transactions from the same account in the 30 minutes before this one is 3 or more",
  ],
  "f.bills_20m": [
    "the number of bill payments from the same account in the 20 minutes before this one is 3 or more",
    "the count of bill payments from the same account in the 20 minutes before this one is 3 or more",
  ],
  "f.cash_count_60m": [
    "the number of MFS cash-outs by the same customer in the 60 minutes before this one is 3 or more",
    "the count of MFS cash-outs by the same customer in the 60 minutes before this one is 3 or more",
  ],
  "f.cashouts_10m": [
    "the number of MFS cash-outs from the same account in the 10 minutes before this one is 3 or more",
    "the count of MFS cash-outs from the same account in the 10 minutes before this one is 3 or more",
  ],
  "f.card_30m": [
    "the number of card payments on the same card in the 30 minutes before this one is 3 or more",
    "the count of card payments on the same card in the 30 minutes before this one is 3 or more",
  ],
  "f.card_cnt_5m": [
    "the number of card payments on the same card in the 5 minutes before this one is 3 or more",
    "the count of card payments on the same card in the 5 minutes before this one is 3 or more",
  ],
  "f.card_count_10m": [
    "the number of card payments on the same card in the 10 minutes before this one is 3 or more",
    "the count of card payments on the same card in the 10 minutes before this one is 3 or more",
  ],
  "f.card_txn_15m": [
    "the number of card payments on the same card in the 15 minutes before this one is 3 or more",
    "the count of card payments on the same card in the 15 minutes before this one is 3 or more",
  ],
  "f.small_card_10m": [
    "the number of small card payments on the same card in the 10 minutes before this one is 3 or more",
    "the count of tiny card payments on the same card in the 10 minutes before this one is 3 or more",
  ],
  "f.dev_big_60m": [
    "the number of outgoing payments of 10000 or more on the same device in the 60 minutes before this one is 3 or more",
    "the count of outgoing transactions of 10000 or more on the same device in the 60 minutes before this one is 3 or more",
  ],
  "f.dev_fail_30m": [
    "the number of failed logins on the same device in the 30 minutes before this one is 3 or more",
    "the count of unsuccessful logins on the same device in the 30 minutes before this one is 3 or more",
  ],
  "f.failed_25m": [
    "the number of failed logins of the same customer in the 25 minutes before this one is 3 or more",
    "the count of unsuccessful logins of the same customer in the 25 minutes before this one is 3 or more",
  ],
  "f.failed_logins_20m": [
    "the number of failed logins of the same customer in the 20 minutes before this one is 3 or more",
    "the count of unsuccessful logins of the same customer in the 20 minutes before this one is 3 or more",
  ],
  "f.failed_logins_30m": [
    "the number of failed logins of the same customer in the 30 minutes before this one is 3 or more",
    "the count of unsuccessful logins of the same customer in the 30 minutes before this one is 3 or more",
  ],
  "f.failed_logins_45m": [
    "the number of failed logins of the same customer in the 45 minutes before this one is 3 or more",
    "the count of unsuccessful logins of the same customer in the 45 minutes before this one is 3 or more",
  ],
  "f.failed_logins_60m": [
    "the number of failed logins of the same customer in the 60 minutes before this one is 3 or more",
    "the count of unsuccessful logins of the same customer in the 60 minutes before this one is 3 or more",
  ],

  // --- features: distinct counts --------------------------------------------
  "f.agents_90m": [
    "the number of different MFS agents that have paid for the same account in the 90 minutes before this one is 3 or more",
    "the number of distinct cash-out agents that have served the same account in the 90 minutes before this one is 3 or more",
  ],
  "f.cp_senders_30m": [
    "the number of different senders to the same payee in the 30 minutes before this one is 3 or more",
    "the number of distinct accounts that sent to the same payee in the 30 minutes before this one is 3 or more",
  ],
  "f.senders_15m": [
    "the number of different senders to the same payee in the 15 minutes before this one is 3 or more",
    "the number of distinct accounts that sent to the same payee in the 15 minutes before this one is 3 or more",
  ],
  "f.senders_to_cp_60m": [
    "the number of different senders to the same payee in the 60 minutes before this one is 3 or more",
    "the number of distinct accounts that sent to the same payee in the 60 minutes before this one is 3 or more",
  ],
  "f.payers_60m": [
    "the number of different payers to the same payee in the 60 minutes before this one is 3 or more",
    "the number of distinct accounts that paid the same payee in the 60 minutes before this one is 3 or more",
  ],
  "f.devices_60m": [
    "the number of different devices used by the same customer in the 60 minutes before this one is 3 or more",
    "the number of distinct devices the same customer logged in from in the 60 minutes before this one is 3 or more",
  ],
  "f.dev_people_60m": [
    "the number of different people on the same device in the 60 minutes before this one is 3 or more",
    "the number of distinct customers on the same device in the 60 minutes before this one is 3 or more",
  ],

  // --- features: sums --------------------------------------------------------
  "f.cust_amt_60m": [
    "the sum of the amounts of the same customer in the 60 minutes before this one is 5000 or more",
    "the total of the money of the same customer in the 60 minutes before this one is 5000 or more",
  ],
  "f.out_new_sum_90m": [
    "the sum of the amounts of transfers to new payees from the same account in the 90 minutes before this one is 5000 or more",
    "the total of the money of transfers to new payees from the same account in the 90 minutes before this one is 5000 or more",
  ],
  "f.out_sum_15m": [
    "the sum of the amounts of outgoing payments from the same account in the 15 minutes before this one is 5000 or more",
    "the total of the money of outgoing payments from the same account in the 15 minutes before this one is 5000 or more",
  ],
  "f.out_sum_30m": [
    "the sum of the amounts of outgoing payments from the same account in the 30 minutes before this one is 5000 or more",
    "the total of the money of outgoing payments from the same account in the 30 minutes before this one is 5000 or more",
  ],
  "f.out_sum_30m_inc": [
    "the sum of the amounts of outgoing payments from the same account including this one in the 30 minutes before this one is 5000 or more",
    "including this one, the total of the money of outgoing payments from the same account in the 30 minutes before this one is 5000 or more",
  ],
  "f.out_sum_60m": [
    "the sum of the amounts of outgoing payments from the same account in the 60 minutes before this one is 5000 or more",
    "the total of the money of outgoing payments from the same account in the 60 minutes before this one is 5000 or more",
  ],
  "f.out_sum_90m": [
    "the sum of the amounts of outgoing payments from the same account in the 90 minutes before this one is 5000 or more",
    "the total of the money of outgoing payments from the same account in the 90 minutes before this one is 5000 or more",
  ],

  // --- features: maxima ------------------------------------------------------
  "f.card_max_30m": [
    "the largest amount of card payments on the same card in the 30 minutes before this one is 5000 or more",
    "the highest amount of card payments on the same card in the 30 minutes before this one is 5000 or more",
  ],
  "f.card_max_120m": [
    "the largest amount of card payments on the same card in the 120 minutes before this one is 5000 or more",
    "the highest amount of card payments on the same card in the 120 minutes before this one is 5000 or more",
  ],
  "f.cash_max_45m": [
    "the largest amount of MFS cash-outs from the same account in the 45 minutes before this one is 5000 or more",
    "the highest amount of MFS cash-outs from the same account in the 45 minutes before this one is 5000 or more",
  ],
  "f.tr_max_60m": [
    "the largest amount of transfers from the same account in the 60 minutes before this one is 5000 or more",
    "the highest amount of transfers from the same account in the 60 minutes before this one is 5000 or more",
  ],

  // --- features: latest values ----------------------------------------------
  "f.last_memo": [
    "the memo of the latest transfer from the same account is \"rent\"",
    "the last memo of a transfer from the same account is \"rent\"",
  ],
  "f.last_out_memo": [
    "the memo of the latest outgoing payment from the same account is \"rent\"",
    "the last memo of an outgoing payment from the same account is \"rent\"",
  ],
  "f.last_reset_method": [
    "the method of the latest password reset of the same customer is \"OTP\"",
    "the last reset method of the same customer is \"OTP\"",
  ],
  "f.new_device": [
    "the new device of the latest device change of the same customer is \"D2\"",
    "the last replacement device of the same customer is \"D2\"",
  ],

  // --- features: minutes since ----------------------------------------------
  "f.mins_since_device_change": [
    "the minutes since the latest device change of the same customer is 60 or less",
    "how many minutes ago the device of the same customer was changed is 60 or less",
  ],
  "f.mins_since_fail": [
    "the minutes since the latest failed login of the same customer is 60 or less",
    "how many minutes ago the last unsuccessful login of the same customer was is 60 or less",
  ],
  "f.mins_since_login": [
    "the minutes since the latest login of the same customer is 60 or less",
    "how many minutes ago the same customer last logged in is 60 or less",
  ],
  "f.mins_since_out": [
    "the minutes since the latest outgoing payment from the same account is 60 or less",
    "how many minutes ago the same account last made an outgoing payment is 60 or less",
  ],
  "f.mins_since_reset": [
    "the minutes since the latest password reset of the same customer is 60 or less",
    "how many minutes ago the password of the same customer was last reset is 60 or less",
  ],
  "f.mins_since_sim_swap": [
    "the minutes since the latest SIM swap of the same customer is 60 or less",
    "how many minutes ago the SIM of the same customer was swapped is 60 or less",
  ],

  // --- built-in facts --------------------------------------------------------
  "account.balance": [
    "the account balance is 10000 or less",
    "the balance of the account is 10000 or less",
  ],
  "txn.hour": [
    "the hour of the transaction is 3 or more",
    "the hour of the day of this event is 3 or more",
  ],
  "txn.geo_is_home": [
    "the geo of the transaction is the customer's home geo is true",
    "the location of the transaction is the home geo of the customer is true",
  ],
  "txn.amount_pct_of_monthly_avg": [
    "the amount as a percentage of the monthly average is 50 or more",
    "the percentage of the monthly average the amount is is 50 or more",
  ],
  "counterparty.is_new": [
    "the payee is new is true",
    "the payee is a payee they have never paid before is true",
  ],
  "counterparty.first_seen_days": [
    "the days since the payee was first seen is 30 or more",
    "the number of days since the payee was first seen is 30 or more",
  ],
  "counterparty.confirmed_fraud": [
    "the payee is a confirmed fraudster is true",
    "the payee has a fraud verdict on record is true",
  ],
  "counterparty.mins_since_beneficiary_add": [
    "the minutes since the beneficiary was added is 60 or less",
    "how many minutes ago the beneficiary was added is 60 or less",
  ],

  // --- event fields ----------------------------------------------------------
  "event.type": [
    "the type of the event is \"TRANSFER\"",
    "the event type is \"TRANSFER\"",
  ],
  "event.amount": [
    "the amount is 5000 or more",
    "the amount of the transaction is 5000 or more",
  ],
  "event.account_id": [
    "the sender's account is \"A1\"",
    "the account of the sender is \"A1\"",
  ],
  "event.customer.id": [
    "the customer id is \"C1\"",
    "the customer's identifier is \"C1\"",
  ],
  "event.customer.segment": [
    "the customer's segment is \"STUDENT\"",
    "the segment of the customer is \"STUDENT\"",
  ],
  "event.customer.age_band": [
    "the customer's age band is \"18-25\"",
    "the age of the customer is \"18-25\"",
  ],
  "event.customer.account_age_days": [
    "the age of the account in days is 30 or more",
    "the account age in days is 30 or more",
  ],
  "event.customer.last_active_days": [
    "the days since the customer was last active is 30 or more",
    "the last active days of the customer is 30 or more",
  ],
  "event.customer.avg_monthly_out": [
    "the monthly average outgoing amount is 5000 or more",
    "the average monthly outgoing amount is 5000 or more",
  ],
  "event.customer.home_geo": [
    "the customer's home geo is \"Dhaka\"",
    "the home geo of the customer is \"Dhaka\"",
  ],
  "event.geo": [
    "the geo is \"Dhaka\"",
    "the location of the transaction is \"Dhaka\"",
  ],
  "event.device_id": [
    "the device id is \"D1\"",
    "the device is \"D1\"",
  ],
  "event.rail": [
    "the rail is \"NPSB\"",
    "the payment rail is \"NPSB\"",
  ],
  "event.memo": [
    "the memo is \"rent\"",
    "the memo of the transaction is \"rent\"",
  ],
  "event.counterparty.account_id": [
    "the payee's account is \"P1\"",
    "the payee account id is \"P1\"",
  ],
  "event.counterparty.bank": [
    "the payee's bank is \"DBBL\"",
    "the bank of the payee is \"DBBL\"",
  ],
  "event.counterparty.name": [
    "the payee's name is \"Ali\"",
    "the name of the payee is \"Ali\"",
  ],
  "event.counterparty.first_seen": [
    "when the payee was first seen is \"2026-01-01\"",
    "the first seen of the payee is \"2026-01-01\"",
  ],
  "event.agent_id": [
    "the agent id is \"AG1\"",
    "the agent who was paid is \"AG1\"",
  ],
  "event.card_id": [
    "the card id is \"C1\"",
    "the card used is \"C1\"",
  ],
  "event.merchant.id": [
    "the merchant id is \"M1\"",
    "the merchant's identifier is \"M1\"",
  ],
  "event.merchant.category": [
    "the merchant's category is \"GROCERY\"",
    "the category of the merchant is \"GROCERY\"",
  ],
  "event.merchant.country": [
    "the merchant's country is \"BD\"",
    "the country of the merchant is \"BD\"",
  ],
  "event.entry_mode": [
    "the entry mode is \"ONLINE\"",
    "the entry mode of the transaction is \"ONLINE\"",
  ],
  "event.biller_category": [
    "the bill's category is \"UTILITY\"",
    "the category of the biller is \"UTILITY\"",
  ],
  "event.source": [
    "the source of the salary is \"ACME\"",
    "the salary came from is \"ACME\"",
  ],
  "event.source_country": [
    "the remittance country is \"AE\"",
    "the country the remittance came from is \"AE\"",
  ],
  "event.success": [
    "the login succeeded is true",
    "the login was successful is true",
  ],
  "event.old_device_id": [
    "the old device id is \"D0\"",
    "the previous device is \"D0\"",
  ],
  "event.new_device_id": [
    "the new device id is \"D2\"",
    "the replacement device is \"D2\"",
  ],
  "event.method": [
    "the password reset method is \"OTP\"",
    "the password was reset by is \"OTP\"",
  ],
  "event.beneficiary.account_id": [
    "the beneficiary's account is \"B1\"",
    "the beneficiary account id is \"B1\"",
  ],
  "event.beneficiary.bank": [
    "the beneficiary's bank is \"DBBL\"",
    "the bank of the beneficiary is \"DBBL\"",
  ],
  "event.beneficiary.name": [
    "the beneficiary's name is \"Ali\"",
    "the name of the beneficiary is \"Ali\"",
  ],
  "event.ref_seq": [
    "the referenced seq is 3",
    "the reference sequence is 3",
  ],
  "event.verdict": [
    "the verdict is \"FRAUD\"",
    "the verdict was is \"FRAUD\"",
  ],
};
