(ns tapalakbot.tracker-currency-test
  (:require [clojure.java.io :as io]
            [clojure.string :as str]
            [clojure.test :refer [deftest is]]
            [next.jdbc :as jdbc]
            [tapalakbot.alert-draft :as draft]
            [tapalakbot.agent-tracking :as agent]
            [tapalakbot.alert-panel :as panel]
            [tapalakbot.monitor.store :as store]
            [tapalakbot.monitor.tracker :as tracker]
            [tapalakbot.search :as search]
            [tapalakbot.tracking :as tracking]))

(def owner {:id "currency-test" :chat-id 101 :thread-id nil})
(def spec {:title "Офис" :queries ["офис"] :price-max 400})

(defn- with-db [f]
  (let [path (.getAbsolutePath (java.io.File/createTempFile "track-currency-" ".db"))
        ds (atom nil)]
    (try
      (with-redefs-fn {#'store/db-path path #'store/ds ds}
        #(do (store/init-db!) (f)))
      (finally (reset! ds nil) (.delete (io/file path))))))

(deftest persisted-currencies-are-distinct-and-changes-invalidate-negatives
  (with-db
    #(let [kgs (:track (tracking/manage! owner :create spec))
           usd (:track (tracking/manage! owner :create (assoc spec :budget-currency "USD")))
           id (:id usd)]
       (is (= "KGS" (:budget_currency kgs)))
       (is (= "USD" (:budget_currency usd)))
       (is (not= (:id kgs) id))
       (is (= :existing (:status (tracking/manage! owner :create (assoc spec :budget-currency "USD")))))
       (store/mark-item-seen! id 11)
       (store/mark-item-rejected! id 12)
       (store/mark-track-checked! id)
       (let [updated (:track (tracking/manage! owner :update {:id id :budget-currency "KGS"}))]
         (is (= "KGS" (:budget_currency updated)))
         (is (nil? (:last_checked_at updated)))
         (is (store/seen-item? id 11))
         (is (not (store/seen-item? id 12))))
       (is (= "KGS" (:budget_currency (store/get-track (:id kgs))))))))

(deftest persisted-unknown-is-not-reinterpreted-on-schedule-change
  (with-db
    #(let [id (get-in (tracking/manage! owner :create spec) [:track :id])]
       (jdbc/execute! (store/get-datasource) ["UPDATE user_tracks SET budget_currency = NULL WHERE id = ?" id])
       (is (nil? (:budget_currency (:track (tracking/manage! owner :update {:id id :notify-interval 12})))))
       (let [captured (atom nil)]
         (with-redefs [search/search (fn [_ options] (reset! captured options))]
           (tracker/search-track (store/get-track id) "Офис"))
         (is (contains? @captured :budget-currency))
         (is (nil? (:budget-currency @captured)))))))

(deftest poll-and-alert-use-the-saved-unit
  (let [captured (atom nil)]
    (with-redefs [search/search (fn [_ options] (reset! captured options))]
      (tracker/search-track {:queries "[\"офис\"]" :price_max 400 :budget_currency "USD"} "Офис"))
    (is (= "USD" (:budget-currency @captured)))
    (is (= 400 (:price-max @captured)))
    (is (str/includes? (panel/conditions {:title "Офис" :price-max 400 :budget-currency "USD" :notify-interval 24}) "400 $"))
    (is (= {:price-min nil :price-max 400 :budget-currency "USD"} (draft/input :budget "до 400 $")))
    (is (= {:price-min nil :price-max 400} (draft/input :budget "до 400")))
    (is (nil? (draft/input :budget "400 $ сом")))))

(deftest agent-uses-source-currency-for-create-and-amendment
  (with-db
    #(let [session (atom {})
           create (agent/execute session owner
                                 {"action" "create" "new_request" true
                                  "user_want" "офис от 200 до 400$" "queries" ["офис"]})
           id (get-in create [:track :id])]
       (is (= :created (:status create)))
       (is (= "USD" (get-in create [:track :price_currency])))
       (is (= [200 400] ((juxt :price_min :price_max) (store/get-track id))))
       (let [updated (agent/execute session owner
                                    {"action" "update" "id" id
                                     "user_want" "офис до 500 евро" "price_max" 500
                                     "price_currency" "KGS"})]
         (is (= :updated (:status updated)))
         (is (= [nil 500] ((juxt :price_min :price_max) (store/get-track id))))
         (is (= "EUR" (get-in updated [:track :price_currency]))))
       (is (= :invalid (:status (agent/execute session owner
                                               {"action" "update" "id" id
                                                "user_want" "офис от 100 сом до 400$"
                                                "price_max" 400}))))
       (is (= :invalid (:status (agent/execute session owner
                                               {"action" "update" "id" id
                                                "price_max" 400 "price_currency" ""}))))
       (is (= "EUR" (:budget_currency (store/get-track id)))))))

(deftest unknown-currency-needs-clarification-for-price-changes
  (with-db
    #(let [id (get-in (tracking/manage! owner :create spec) [:track :id])]
       (jdbc/execute! (store/get-datasource) ["UPDATE user_tracks SET budget_currency = NULL WHERE id = ?" id])
       (is (= :invalid (:status (tracking/manage! owner :update {:id id :price-max 500}))))
       (is (= :updated (:status (tracking/manage! owner :update {:id id :notify-interval 12}))))
       (is (nil? (:budget_currency (store/get-track id)))))))
