(ns tapalakbot.dynamic-pages-test
  (:require [clojure.test :refer [deftest is]]
            [clojure.string :as str]
            [tapalakbot.render :as render]
            [tapalakbot.result-store :as store]))

(defn- dense-card [id]
  {:id id :result-index id :title (str "Планшет " id)
   :price (+ 1000 id) :currency "KGS" :price-kgs (+ 1000 id)
   :desc "Экран работает. На корпусе царапины. В комплекте зарядка."
   :params (into {} (for [n (range 16)]
                     [(str "Параметр " n) (apply str (repeat 30 "Подробное значение "))]))
   :url (str "https://lalafo.kg/ad/" id)
   :image (str "https://img.example/" id ".jpg")
   :decision {:fit :direct :warnings []}})

(defn- consume-pages [owner cursor opts]
  (loop [collected [] pages []]
    (let [{:keys [status cards] :as page} (store/next-result-page! owner cursor render/page-size)]
      (case status
        :exhausted {:cards collected :pages pages}
        :page (do
                (is (seq cards) "a successful page advances the cursor")
                (is (< (count collected) 80) "pagination terminates")
                (is (< (alength (.getBytes (render/render-results-rich cards opts) "UTF-8")) 32768))
                (if (and (seq cards) (< (count collected) 80))
                  (recur (into collected cards) (conj pages page))
                  {:cards collected :pages pages}))
        (throw (ex-info "Unexpected owned page state" {:status status}))))))

(deftest dense-results-survive-first-next-and-sort-without-loss
  (with-redefs [store/result-pools (atom {})]
    (let [cards (mapv dense-card (range 1 46))
          opts {:pool-count 45 :sort-mode :price-asc}
          first-page (render/result-page cards opts)
          cursor (store/cache-result-pool! "owner" "планшет" cards (count first-page) opts)]
      (is (= 5 (count first-page)))
      (is (= :stale (:status (store/next-result-page! "foreign" cursor render/page-size))))
      (let [rest-pages (consume-pages "owner" cursor opts)]
        (is (= (mapv :id cards) (mapv :id (into first-page (:cards rest-pages)))))
        (is (= (range (inc (count first-page)) 46)
               (mapcat (fn [{:keys [start cards]}] (range start (+ start (count cards))))
                       (:pages rest-pages)))))
      (let [{next-cursor :cursor-id sorted-page :cards}
            (store/sort-result-pool! "owner" cursor :price-desc render/page-size)
            remainder (consume-pages "owner" next-cursor (assoc opts :sort-mode :price-desc))
            delivered (into sorted-page (:cards remainder))]
        (is (= :stale (:status (store/next-result-page! "owner" cursor render/page-size))))
        (is (= (vec (range 45 0 -1)) (mapv :id delivered)))
        (is (= (vec (range 1 46)) (mapv :result-index delivered)))
        (is (= 45 (count (distinct (map :url delivered)))))
        (is (every? #(str/includes? (:desc %) "царапины") delivered))))))
