(ns tapalakbot.budget-fx-test
  (:require [clojure.test :refer [deftest is]]
            [tapalakbot.budget-fx :as fx])
  (:import [java.time LocalDate]))

(defn- quotes [date]
  (#'fx/parse-feed
   (.getBytes (str "<CurrencyRates Date='" date "'><Currency ISOCode='USD'><Nominal>1</Nominal>"
                   "<Value>87,4500</Value></Currency><Currency ISOCode='KZT'><Nominal>10</Nominal>"
                   "<Value>1,8750</Value></Currency></CurrencyRates>") "UTF-8")
   (LocalDate/parse "2026-12-11")))

(deftest official-quote-is-scaled-by-nominal-and-keeps-its-effective-date
  (with-redefs-fn {#'fx/quotes #(quotes "11.12.2026")}
    #(do (is (= [nil 34980.0000M "2026-12-11"]
                ((juxt :price-min :price-max :as-of) (fx/kgs-bounds "USD" nil 400))))
         (is (= 18.7500M (:price-min (fx/kgs-bounds "KZT" 100 nil))))
         (is (nil? (fx/kgs-bounds "GBP" nil 400))))))

(deftest stale-or-future-rates-are-not-budget-evidence
  (is (some? (quotes "09.12.2026")))
  (is (nil? (quotes "03.12.2026")))
  (is (nil? (quotes "12.12.2026"))))

(deftest repeated-conversions-cache-success-and-failure
  (doseq [available? [true false]]
    (let [calls (atom 0)
          cache (atom nil)]
      (with-redefs-fn {#'fx/cache cache #'fx/fetch-quotes (fn [_] (swap! calls inc)
                                                           (when available? (quotes "11.12.2026")))}
        #(do (dotimes [_ 2]
               (is (= (when available? 34980M) (:price-max (fx/kgs-bounds "USD" nil 400)))))
             (is (= 1 @calls))
             (swap! cache assoc :until 0)
             (fx/kgs-bounds "USD" nil 400)
             (is (= 2 @calls)))))))
