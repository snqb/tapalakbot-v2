(ns tapalakbot.office-budget-test
  (:require [cheshire.core :as json]
            [clojure.string :as str]
            [clojure.test :refer [deftest is]]
            [tapalakbot.budget-fx :as fx]
            [tapalakbot.conversation :as conversation]
            [tapalakbot.core :as core]
            [tapalakbot.jev :as jev]
            [tapalakbot.lalafo :as lalafo]
            [tapalakbot.query-budget :as parser]
            [tapalakbot.render :as render]
            [tapalakbot.request-budget :as budget]
            [tapalakbot.search :as search]))

(def office "офисное помещение до 400$ Бишкек центр")

(deftest actual-office-budget-survives-tool-mistakes-and-a-session-restart
  (let [session (atom {})
        search! (:execute (some #(when (= "search" (:name %)) %) core/tools))
        offers (mapv (fn [[id price currency]]
                       {"id" id "title" "Сдаётся офис в центре" "currency" currency
                        "price" price "url" (str "/item/" id)})
                     [[1 350 "USD"] [2 400 "USD"] [3 "400,01" "USD"]
                      [4 34980 "KGS"] [5 34981 "KGS"] [6 1 nil]])
        ask! (fn [message args]
               (binding [core/*current-session* session core/*current-message* message]
                 (search! (merge {"user_want" "офис в центре" "queries" ["офис"]} args)))
               (conversation/current session))]
    (with-redefs [lalafo/get-json (constantly {"items" offers})
                  fx/kgs-bounds (fn [_ lo hi] {:price-min (when lo (* lo 87.45M))
                                                :price-max (when hi (* hi 87.45M)) :as-of "2026-12-11"})
                  ;; Observe the real admitted IDs before (and independent of) semantic selection.
                  jev/select-cards (fn [_ rows _] {:cards rows})]
      (let [r (ask! office {"new_request" true "price_max" 400 "price_currency" "KGS"})]
        (is (= [400 "USD"] ((juxt :price-max :budget-currency) r)))
        (is (= #{"1" "2" "4"} (set (:pool-ids r)))))
      ;; Replay a pre-migration session: its text and number survived but no unit was stored.
      (swap! session update-in ["data" "buying-request"] dissoc :budget-currency)
      (reset! session (json/parse-string (json/generate-string @session)))
      (let [r (ask! "почему так мало, офис ищу" {"price_max" nil "price_min" nil})]
        (is (= [400 "USD"] ((juxt :price-max :budget-currency) r)))
        (is (= #{"1" "2" "4"} (set (:pool-ids r)))))
      (let [r (ask! "покажи ещё" {"price_max" 35000 "price_currency" "KGS"})]
        (is (= [400 "USD"] ((juxt :price-max :budget-currency) r)))
        (is (= #{"1" "2" "4"} (set (:pool-ids r)))))
      (is (= [300 400 "USD"] ((juxt :price-min :price-max :budget-currency)
                              (ask! "теперь от 300" {"price_min" 300}))))
      (is (= ["1"] (:pool-ids (ask! "теперь до 350" {"price_max" 350}))))
      (let [r (ask! "теперь до 34 980 сом" {"price_max" 34980 "price_currency" "USD"})]
        (is (= ["4"] (:pool-ids r))) (is (= "KGS" (:budget-currency r))))
      (is (= 6 (count (:pool-ids (ask! "без бюджета" {"clear_budget" true})))))
      (is (nil? (:price-max (ask! "ищу принтер" {"new_request" true})))))))

(deftest budget-spans-require-compatible-units
  (doseq [text ["офис от $300 до $400" "офис 300–400 USD" "офис от 300 до 400 долларов"]]
    (let [r (parser/parse text)]
      (is (= ["офис" "USD" {:price-min 300 :price-max 400}]
             ((juxt :query :budget-currency :bounds) r)) text)))
  (is (:clarification (budget/resolve-options "офис от 300 USD до 400 сом" nil nil {} nil)))
  (is (= "USD" (:budget-currency (budget/restore-unit {:user-want office :price-max 400}))))
  (is (nil? (:budget-currency (budget/restore-unit {:user-want office :price-max 600}))))
  (is (nil? (:price-max (budget/resolve-options office office nil {} {:price-max nil}))))
  (is (str/includes? (render/selection-summary-text {:collection {:fx-unavailable-skipped 5}})
                     "без курса не проверено: 5")))

(deftest mixed-currency-range-never-becomes-an-unbounded-search
  (let [q "офис от 300 USD до 400 сом"]
    (with-redefs [lalafo/get-json (fn [& _] (throw (AssertionError. "unexpected fetch")))]
      (is (= :unavailable (:search-status (search/search q)))))
    (with-redefs [lalafo/get-json (constantly {"items" [{"id" 1 "url" "/office" "title" "Офис"
                                                          "price" 400 "currency" "USD"}]})
                  jev/select-cards (fn [query cards opts]
                                     (is (not (str/includes? query "300 USD")))
                                     (is (= "USD" (:budget-currency opts)))
                                     {:cards cards})]
      (is (= [1] (mapv :id (:cards (search/search q {:budget-override? true :price-max 400
                                                      :budget-currency "USD"}))))))))

(deftest rental-discovery-from-the-tool-keeps-the-source-price-and-task
  (let [session (atom {}) captured (atom nil) requests (atom #{})
        search! (:execute (some #(when (= "search" (:name %)) %) core/tools))
        row (fn [id desc] {"id" id "url" (str "/offer/" id) "title" "Кабинет" "description" desc})
        run! (fn [message args]
               (binding [core/*current-session* session core/*captured-search* captured core/*current-message* message]
                 (search! (merge {"user_want" "отдельный кабинет" "queries" ["кабинет"]} args)))
               @captured)]
    (with-redefs [lalafo/get-json (fn [_ _ params]
                                   (swap! requests conj params)
                                   {"items" (if (:category_id params)
                                              [(assoc (row 1 "Аренда на месяц") "price" 400 "currency" "USD")]
                                              [(row 2 "Отдельный кабинет. Цена 27 000 сом. Без мебели.")
                                               (row 3 "Цена 36 000 сом.")
                                               (row 4 "Цена 350 сом за метр.")
                                               (row 5 "Цена 25 000 сом. Цена 45 000 сом.")
                                               (row 6 "Депозит 25 000 сом.")
                                               (row 7 "Старая цена 20 000 сом.")
                                               (assoc (row 8 "Цена 27 000 сом.") "price" 500 "currency" "USD")])})
                  fx/kgs-bounds (constantly {:price-max 34980.3M :as-of "2026-12-11"})
                  jev/select-cards (fn [_ cards _] {:cards cards})]
      (let [r (run! "снять отдельный кабинет до $400" {"new_request" true "rental_category" "Аренда офисов"})
            card (some #(when (= 2 (:id %)) %) (:cards r))]
        (is (= #{1 2} (set (:evaluated-ids r))))
        (is (= {:quote "Цена 27 000 сом" :amount 27000M :currency "KGS"} (:budget-text-evidence card)))
        (is (= 34980.3M (get-in card [:budget-comparison :price-max])))
        (is (nil? (:price card)))
        (is (nil? (search/card-price-kgs card)))
        (is (not (str/includes? (str (conversation/preview [card])) "27 000")))
        (is (some #(and (= 2068 (:category_id %)) (= 34981 (get % "price[to]")) (nil? (:q %))) @requests))
        (is (some #(and (= "кабинет" (:q %)) (nil? (:category_id %)) (nil? (get % "price[to]"))) @requests)))
      (reset! session (json/parse-string (json/generate-string @session)))
      (is (= #{1 2} (set (:evaluated-ids (run! "покажи ещё" {})))))
      (is (empty? (:evaluated-ids (run! "хочу кресло до $400" {"new_request" true}))))
      (is (nil? (:rental-category (conversation/current session)))))))
