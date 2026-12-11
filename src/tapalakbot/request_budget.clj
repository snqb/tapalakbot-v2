(ns tapalakbot.request-budget
  "Resolve the user's budget before issuing a search; never let a bare tool number change currency."
  (:require [clojure.string :as str]
            [tapalakbot.query-budget :as budget]))

(def ^:private bound-keys [:price-min :price-max])

(defn restore-unit
  "Old sessions stored whole numbers only. Recover a stated unit only for exactly those bounds."
  [request]
  (if (or (contains? request :budget-currency) (not (some request bound-keys))) request
    (let [{:keys [bounds budget-currency mixed-currencies?]} (budget/parse (str (:user-want request)))]
      (assoc request :budget-currency
             (cond mixed-currencies? nil
                   (nil? budget-currency) "KGS"
                   (= (map request bound-keys) (map bounds bound-keys)) budget-currency)))))

(defn resolve-options [message query previous args override]
  (let [literal (budget/parse (str message))
        parsed (if (= message query) literal (budget/parse (str query)))
        clear? (true? (get args "clear_budget"))
        previous (when previous (restore-unit previous))
        active? (and previous (some previous bound-keys))
        tool-unit (some-> (get args "price_currency") str/trim str/upper-case not-empty)
        supplied {:price-min (get args "price_min") :price-max (get args "price_max")}
        ;; A quoted seller price on a follow-up isn't a new budget. Accept a
        ;; budget expression, an amount-only reply, or a matching tool amendment.
        stated (when (or (not active?) (:qualified? literal) (str/blank? (:query literal))
                         (some (fn [k] (and (get supplied k) (= (get supplied k) (get-in literal [:bounds k]))))
                               bound-keys))
                 (:bounds literal))
        stated-unit (when stated (:budget-currency literal))
        prior-unit (:budget-currency previous)
        unit (cond (contains? override :budget-currency) (:budget-currency override)
                   stated-unit stated-unit
                   active? prior-unit
                   :else (or (:budget-currency parsed) tool-unit "KGS"))
        result (cond override override
                     clear? {:price-min nil :price-max nil}
                     stated (merge (when (and active? (= prior-unit unit)) (select-keys previous bound-keys))
                                   (into {} (filter (comp some? val)) stated))
                     active? (select-keys previous bound-keys)
                     (:bounds parsed) (:bounds parsed)
                     :else supplied)
        {:keys [price-min price-max]} result]
    (cond
      (and (not override) (not clear?)
           (or (:mixed-currencies? literal) (and (not stated) (:mixed-currencies? parsed))))
      {:clarification "В какой валюте задать обе границы бюджета?"}
      (and price-min price-max (> price-min price-max))
      {:clarification "Минимальная цена выше максимальной. Какие границы оставить?"}
      :else (cond-> (assoc result :budget-override? true)
              (or price-min price-max) (assoc :budget-currency unit)))))
